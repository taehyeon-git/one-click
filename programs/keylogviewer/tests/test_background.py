"""Headless background-server checks; all real sockets use loopback only."""

from __future__ import annotations

import ast
import builtins
from contextlib import closing
import hashlib
import json
from pathlib import Path
import socket
import sqlite3
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
from urllib.request import urlopen

from ucc_viewer import background, windows_entry
from ucc_viewer.background import BackgroundConfig, WindowsSessionMutex
from ucc_viewer.server import create_server


class FakeMutex:
    def __init__(self, acquired=True, error=None):
        self.acquired = acquired
        self.error = error
        self.acquire_count = 0
        self.close_count = 0

    def acquire(self):
        self.acquire_count += 1
        if self.error:
            raise self.error
        return self.acquired

    def close(self):
        self.close_count += 1


class BackgroundFixture(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="ucc-background-test-")
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name) / "한글 테스트"
        self.directory.mkdir()
        environment = patch.dict("os.environ", {"LOCALAPPDATA": str(self.directory / "appdata")})
        environment.start()
        self.addCleanup(environment.stop)
        self.database = self.directory / "기록.sqlite"
        self.log_path = self.directory / "logs" / "server.log"
        self.canary = "DB_BODY_MUST_NOT_APPEAR_IN_LOG_한글_97c4"
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("CREATE TABLE keylogger (id INTEGER PRIMARY KEY, content TEXT NOT NULL)")
            connection.execute("INSERT INTO keylogger VALUES (1, ?)", (self.canary,))

    def config(self, *, database=None, port=0):
        return BackgroundConfig(database=database or self.database, host="127.0.0.1", port=port)

    def read_log(self):
        return self.log_path.read_text(encoding="utf-8") if self.log_path.exists() else ""

    def invoke(self, config=None, **options):
        self.mutex = FakeMutex()
        options.setdefault("mutex_factory", lambda: self.mutex)
        return background.run(config or self.config(), log_path=self.log_path, **options)


class BackgroundEntryTests(BackgroundFixture):
    def test_defaults_are_fixed_and_main_passes_them_without_gui(self):
        config = background.parse_args([])
        self.assertEqual(str(config.database), r"C:\root\cosmohacks\test.db")
        self.assertEqual(config.host, "0.0.0.0")
        self.assertEqual(config.port, 8765)
        with patch.object(background, "run", return_value=0) as run:
            self.assertEqual(background.main([], log_path=self.log_path), 0)
            self.assertEqual(run.call_args.args[0], config)
            self.assertEqual(run.call_args.kwargs["log_path"], self.log_path)

    def test_explicit_debug_arguments_keep_loopback_and_unicode_path(self):
        config = background.parse_args([
            "--db", str(self.database), "--host", "127.0.0.1", "--port", "9876",
        ])
        self.assertEqual(config.database, self.database)
        self.assertEqual(config.host, "127.0.0.1")
        self.assertEqual(config.port, 9876)

    def test_background_and_entry_have_no_gui_or_browser_imports(self):
        package = Path(background.__file__).parent
        for filename in ("background.py", "windows_entry.py"):
            with self.subTest(filename=filename):
                tree = ast.parse((package / filename).read_text(encoding="utf-8"))
                imports = []
                for node in ast.walk(tree):
                    if isinstance(node, ast.Import):
                        imports.extend(alias.name for alias in node.names)
                    elif isinstance(node, ast.ImportFrom) and node.module:
                        imports.append(node.module)
                self.assertFalse(any(name.split(".")[0] in {"tkinter", "webbrowser"} for name in imports))
                self.assertFalse(any("launcher" in name.split(".") for name in imports))


class BackgroundFailureTests(BackgroundFixture):
    def test_logger_close_failure_returns_error_without_escaping_main(self):
        failing_handler = Mock()
        failing_handler.close.side_effect = OSError("simulated flush or close failure")
        second_handler = Mock()
        logger = Mock()
        logger.handlers = [failing_handler, second_handler]
        server = Mock(server_address=("127.0.0.1", 9876))
        mutex = FakeMutex()
        with patch.object(background, "_logger", return_value=logger):
            result = background.main(
                ["--db", str(self.database), "--host", "127.0.0.1", "--port", "9876"],
                log_path=self.log_path, server_factory=lambda *args, **kwargs: server,
                mutex_factory=lambda: mutex,
            )
        self.assertEqual(result, 1)
        server.server_close.assert_called_once()
        self.assertEqual(mutex.close_count, 1)
        failing_handler.close.assert_called_once()
        second_handler.close.assert_called_once()
        self.assertEqual(logger.removeHandler.call_count, 2)

    def test_missing_corrupt_and_wrong_schema_databases_fail_without_demo(self):
        missing = self.directory / "missing.db"
        corrupt = self.directory / "corrupt.db"
        corrupt.write_bytes(b"not a SQLite database")
        wrong = self.directory / "wrong.db"
        with closing(sqlite3.connect(wrong)) as connection, connection:
            connection.execute("CREATE TABLE unrelated (id INTEGER, text TEXT)")
        for database in (missing, corrupt, wrong):
            with self.subTest(database=database.name):
                self.assertNotEqual(self.invoke(self.config(database=database)), 0)
                self.assertEqual(self.mutex.close_count, 1)
                self.assertTrue(self.read_log().strip())
                self.assertNotIn("Traceback", self.read_log())
                self.assertNotIn(self.canary, self.read_log())
        self.assertFalse(missing.exists())

    def test_busy_port_fails_and_closes_its_mutex(self):
        with closing(socket.socket(socket.AF_INET, socket.SOCK_STREAM)) as occupied:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                occupied.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            occupied.bind(("127.0.0.1", 0))
            occupied.listen(1)
            self.assertNotEqual(self.invoke(self.config(port=occupied.getsockname()[1])), 0)
            self.assertEqual(self.mutex.close_count, 1)
            self.assertTrue(self.read_log().strip())

    def test_duplicate_instance_exits_without_constructing_a_server(self):
        mutex = FakeMutex(acquired=False)
        factory = Mock(side_effect=AssertionError("Duplicate instance must not create a server"))
        result = self.invoke(mutex_factory=lambda: mutex, server_factory=factory)
        self.assertEqual(result, 0)
        self.assertEqual(mutex.acquire_count, 1)
        self.assertEqual(mutex.close_count, 1)
        factory.assert_not_called()

    def test_unexpected_exception_text_and_database_content_are_not_logged(self):
        factory = Mock(side_effect=RuntimeError(self.canary))
        self.assertNotEqual(self.invoke(server_factory=factory), 0)
        self.assertEqual(self.mutex.close_count, 1)
        self.assertTrue(self.read_log().strip())
        self.assertNotIn(self.canary, self.read_log())
        self.assertNotIn("Traceback", self.read_log())


class WindowedEntryGuardTests(BackgroundFixture):
    def test_runtime_and_fallback_logging_errors_return_exit_one(self):
        for secondary_error in (None, OSError("simulated log disk failure")):
            with self.subTest(log_failure=secondary_error is not None), \
                    patch.object(background, "main", side_effect=RuntimeError(self.canary)) as launch, \
                    patch.object(background, "record_startup_failure", side_effect=secondary_error) as record:
                self.assertEqual(windows_entry.main(), 1)
                launch.assert_called_once()
                record.assert_called_once()

    def test_import_failure_returns_exit_one_without_starting_any_app(self):
        original_import = builtins.__import__

        def missing_background(name, *args, **kwargs):
            if name == "ucc_viewer.background":
                raise ImportError("simulated packaged module failure")
            return original_import(name, *args, **kwargs)

        with patch("builtins.__import__", side_effect=missing_background):
            self.assertEqual(windows_entry.main(), 1)


class BackgroundServerTests(BackgroundFixture):
    def test_real_loopback_server_reads_updates_and_closes_after_serve_forever(self):
        serving = threading.Event()
        servers = []
        results = []
        mutex = FakeMutex()

        def factory(source, **options):
            self.assertEqual(options["host"], "127.0.0.1")
            self.assertEqual(options["mode"], "sqlite")
            server = create_server(source, **options)
            original = server.serve_forever

            def serve_forever(*args, **kwargs):
                serving.set()
                return original(*args, **kwargs)

            server.serve_forever = serve_forever
            servers.append(server)
            return server

        before = hashlib.sha256(self.database.read_bytes()).digest()
        worker = threading.Thread(target=lambda: results.append(background.run(
            self.config(), log_path=self.log_path, server_factory=factory, mutex_factory=lambda: mutex,
        )))
        worker.start()
        try:
            self.assertTrue(serving.wait(timeout=5), "The background server did not enter serve_forever")
            port = servers[0].server_address[1]

            def fetch(route):
                with urlopen(f"http://127.0.0.1:{port}{route}", timeout=5) as response:
                    return json.loads(response.read())

            self.assertEqual(fetch("/api/config")["mode"], "sqlite")
            self.assertEqual(fetch("/api/snapshot")["records"][0]["text"], self.canary)
            self.assertEqual(hashlib.sha256(self.database.read_bytes()).digest(), before)
            with closing(sqlite3.connect(self.database)) as connection, connection:
                connection.execute("UPDATE keylogger SET content = content || ? WHERE id = 1", ("\n추가 입력",))
            after_update = hashlib.sha256(self.database.read_bytes()).digest()
            record = fetch("/api/snapshot")["records"][0]
            self.assertEqual(record["id"], "1")
            self.assertEqual(record["text"], self.canary + "\n추가 입력")
            self.assertEqual(hashlib.sha256(self.database.read_bytes()).digest(), after_update)
        finally:
            if servers and serving.is_set():
                servers[0].shutdown()
            worker.join(timeout=5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(results, [0])
        self.assertEqual(mutex.close_count, 1)
        self.assertEqual(servers[0].socket.fileno(), -1)
        self.assertNotIn(self.canary, self.read_log())
        self.assertNotIn("추가 입력", self.read_log())


class WindowsMutexTests(unittest.TestCase):
    def kernel(self, handle=123, last_error=0):
        return SimpleNamespace(
            CreateMutexW=Mock(return_value=handle),
            GetLastError=Mock(return_value=last_error),
            CloseHandle=Mock(return_value=True),
        )

    def test_new_mutex_handle_is_kept_until_close_and_closed_once(self):
        kernel = self.kernel()
        mutex = WindowsSessionMutex(name="Local\\UnitTestOnly", kernel32=kernel)
        self.assertTrue(mutex.acquire())
        kernel.CreateMutexW.assert_called_once_with(None, False, "Local\\UnitTestOnly")
        kernel.CloseHandle.assert_not_called()
        mutex.close()
        mutex.close()
        kernel.CloseHandle.assert_called_once_with(123)

    def test_existing_mutex_handle_is_closed_before_duplicate_return(self):
        kernel = self.kernel(last_error=183)
        mutex = WindowsSessionMutex(name="Local\\UnitTestOnly", kernel32=kernel)
        self.assertFalse(mutex.acquire())
        kernel.CloseHandle.assert_called_once_with(123)
        mutex.close()
        kernel.CloseHandle.assert_called_once_with(123)

    def test_failed_mutex_creation_does_not_close_an_invalid_handle(self):
        kernel = self.kernel(handle=0, last_error=5)
        mutex = WindowsSessionMutex(name="Local\\UnitTestOnly", kernel32=kernel)
        with self.assertRaises(OSError):
            mutex.acquire()
        mutex.close()
        kernel.CloseHandle.assert_not_called()


if __name__ == "__main__":
    unittest.main()
