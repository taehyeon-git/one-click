"""Headless tests for the packaged Windows viewer's configuration and lifecycle."""

from __future__ import annotations

from contextlib import closing
from dataclasses import replace
import hashlib
import json
from pathlib import Path
import queue
import socket
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import patch
from urllib.request import urlopen

from ucc_viewer.launcher import (
    DEFAULT_DB, LaunchConfig, ServerController, validate_inputs,
)
from ucc_viewer import launcher
from ucc_viewer.server import ViewerError


class LauncherFixture(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="ucc-launcher-test-")
        self.addCleanup(self.temporary.cleanup)
        environment = patch.dict("os.environ", {"LOCALAPPDATA": str(Path(self.temporary.name) / "appdata")})
        environment.start()
        self.addCleanup(environment.stop)
        self.directory = Path(self.temporary.name) / "한글 데이터 폴더"
        self.directory.mkdir()
        self.database = self.directory / "촬영 기록.sqlite"
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("CREATE TABLE keylogger (id INTEGER PRIMARY KEY, content TEXT NOT NULL)")
            connection.execute("INSERT INTO keylogger VALUES (1, ?)", ("처음 기록 🧪",))

    def config(self, **options):
        # Explicit loopback is essential: the GUI's network default is intentional.
        values = {"database": self.database, "host": "127.0.0.1", "port": 0}
        values.update(options)
        return LaunchConfig(**values)

    def controller(self):
        controller = ServerController()
        self.addCleanup(self.close_controller, controller)
        return controller

    def close_controller(self, controller):
        controller.stop()
        controller.join(timeout=5)
        self.assertEqual(controller.state, "stopped")

    def event(self, controller, expected):
        deadline = time.monotonic() + 5
        observed = []
        while time.monotonic() < deadline:
            try:
                event = controller.events.get(timeout=max(0.01, deadline - time.monotonic()))
            except queue.Empty:
                break
            observed.append(event)
            if event["type"] == expected:
                return event
            if event["type"] == "error" and expected != "error":
                self.fail(f"Unexpected launcher error: {event}")
        self.fail(f"No {expected!r} event received; events={observed!r}, state={controller.state!r}")

    def fetch(self, port, route):
        with urlopen(f"http://127.0.0.1:{port}{route}", timeout=5) as response:
            self.assertEqual(response.status, 200)
            return json.loads(response.read())


class LauncherInputTests(LauncherFixture):
    def test_fixed_database_and_network_defaults_require_no_user_settings(self):
        self.assertEqual(str(DEFAULT_DB), r"C:\root\cosmohacks\test.db")
        config = LaunchConfig(database=DEFAULT_DB)
        self.assertEqual(config.host, "0.0.0.0")
        self.assertEqual(config.port, 8765)

    def test_existing_unicode_database_and_ui_values_are_validated(self):
        config = validate_inputs(str(self.database), "127.0.0.1", "8765")
        self.assertEqual(config.database, self.database.resolve())
        self.assertEqual(config.host, "127.0.0.1")
        self.assertEqual(config.port, 8765)

    def test_empty_database_is_rejected_instead_of_selecting_a_demo(self):
        with self.assertRaises(ViewerError):
            validate_inputs("", "127.0.0.1", "8765")

    def test_invalid_host_and_port_values_are_rejected(self):
        for host in ("localhost", "::1", "192.168.1.999", ""):
            with self.subTest(host=host), self.assertRaises(ViewerError):
                validate_inputs(str(self.database), host, "8765")
        for port in ("0", "-1", "65536", "8.5", "invalid", ""):
            with self.subTest(port=port), self.assertRaises(ViewerError):
                validate_inputs(str(self.database), "127.0.0.1", port)

    def test_ephemeral_port_requires_explicit_test_option(self):
        config = validate_inputs(str(self.database), "127.0.0.1", 0, allow_ephemeral=True)
        self.assertEqual(config.port, 0)


class LauncherEntryTests(LauncherFixture):
    def test_normal_launch_automatically_starts_fixed_config_without_setup_inputs(self):
        with patch.object(launcher.tk, "Tk") as tk, patch.object(launcher, "LauncherApp") as app, \
                patch.object(launcher.messagebox, "showerror") as error_dialog:
            self.assertEqual(launcher.main([]), 0)
            config = app.call_args.kwargs["config"]
            self.assertEqual(config.database, DEFAULT_DB)
            self.assertEqual(config.host, "0.0.0.0")
            self.assertEqual(config.port, 8765)
            self.assertTrue(app.call_args.kwargs["auto_start"])
            self.assertTrue(app.call_args.kwargs["open_browser_on_start"])
            error_dialog.assert_not_called()
            tk.return_value.mainloop.assert_called_once()

    def test_explicit_test_overrides_do_not_open_a_real_gui_or_browser(self):
        with patch.object(launcher.tk, "Tk"), patch.object(launcher, "LauncherApp") as app:
            result = launcher.main([
                "--db", str(self.database), "--host", "127.0.0.1", "--port", "9876", "--no-browser",
            ])
            self.assertEqual(result, 0)
            config = app.call_args.kwargs["config"]
            self.assertEqual(config.database, self.database)
            self.assertEqual(config.host, "127.0.0.1")
            self.assertEqual(config.port, 9876)
            self.assertTrue(app.call_args.kwargs["auto_start"])
            self.assertFalse(app.call_args.kwargs["open_browser_on_start"])


class LauncherLifecycleTests(LauncherFixture):
    def test_real_database_start_update_stop_and_restart(self):
        controller = self.controller()
        config = self.config()
        before = hashlib.sha256(self.database.read_bytes()).digest()
        self.assertTrue(controller.start(config))
        started = self.event(controller, "started")
        port = started["port"]
        self.assertGreater(port, 0)
        self.assertEqual(controller.state, "running")
        self.assertFalse(controller.start(config))
        self.assertEqual(controller.port, port)
        self.assertEqual(self.fetch(port, "/api/config")["mode"], "sqlite")
        self.assertEqual(self.fetch(port, "/api/snapshot")["records"][0]["text"], "처음 기록 🧪")
        self.assertEqual(hashlib.sha256(self.database.read_bytes()).digest(), before)

        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("UPDATE keylogger SET content = content || ? WHERE id = 1", ("\n추가된 한글",))
        updated = hashlib.sha256(self.database.read_bytes()).digest()
        snapshot = self.fetch(port, "/api/snapshot")
        self.assertEqual(snapshot["records"][0]["id"], "1")
        self.assertEqual(snapshot["records"][0]["text"], "처음 기록 🧪\n추가된 한글")
        self.assertEqual(hashlib.sha256(self.database.read_bytes()).digest(), updated)

        controller.stop()
        self.event(controller, "stopped")
        controller.join(timeout=5)
        self.assertEqual(controller.state, "stopped")
        self.assertTrue(controller.start(replace(config, port=port)))
        self.assertEqual(self.event(controller, "started")["port"], port)
        self.assertEqual(self.fetch(port, "/api/snapshot")["records"][0]["text"], "처음 기록 🧪\n추가된 한글")

    def test_missing_corrupt_and_wrong_schema_databases_report_errors_without_demo(self):
        missing = self.directory / "missing.db"
        corrupt = self.directory / "corrupt.db"
        corrupt.write_bytes(b"This is not a SQLite database.")
        wrong_schema = self.directory / "wrong-schema.db"
        with closing(sqlite3.connect(wrong_schema)) as connection, connection:
            connection.execute("CREATE TABLE unrelated (id INTEGER PRIMARY KEY, text TEXT)")
        for database in (missing, corrupt, wrong_schema):
            with self.subTest(database=database.name):
                controller = self.controller()
                self.assertTrue(controller.start(self.config(database=database)))
                event = self.event(controller, "error")
                self.assertTrue(event["message"].strip())
                self.assertNotIn("Traceback", event["message"])
                controller.join(timeout=5)
                self.assertEqual(controller.state, "stopped")
        self.assertFalse(missing.exists())

    def test_busy_port_reports_clear_error_and_does_not_replace_existing_server(self):
        with closing(socket.socket(socket.AF_INET, socket.SOCK_STREAM)) as occupied:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                occupied.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            occupied.bind(("127.0.0.1", 0))
            occupied.listen(1)
            port = occupied.getsockname()[1]
            controller = self.controller()
            self.assertTrue(controller.start(self.config(port=port)))
            event = self.event(controller, "error")
            self.assertIn("포트", event["message"])
            controller.join(timeout=5)
            self.assertEqual(controller.state, "stopped")

    def test_stop_before_start_and_repeated_stop_are_safe(self):
        controller = self.controller()
        controller.stop()
        controller.stop()
        controller.join(timeout=1)
        self.assertEqual(controller.state, "stopped")

    def test_stop_during_startup_finishes_without_a_worker_or_socket_leak(self):
        controller = self.controller()
        self.assertTrue(controller.start(self.config()))
        controller.stop()
        controller.join(timeout=5)
        self.assertEqual(controller.state, "stopped")
        self.assertFalse(controller.is_alive())
        self.assertIsNone(controller.port)

    def test_missing_database_can_be_created_and_retried_with_same_controller(self):
        database = self.directory / "나중에 준비한 DB.sqlite"
        controller = self.controller()
        config = self.config(database=database)
        self.assertTrue(controller.start(config))
        self.event(controller, "error")
        controller.join(timeout=5)
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("CREATE TABLE keylogger (id INTEGER PRIMARY KEY, content TEXT NOT NULL)")
            connection.execute("INSERT INTO keylogger VALUES (1, 'retry succeeded')")
        self.assertTrue(controller.start(config))
        port = self.event(controller, "started")["port"]
        self.assertEqual(self.fetch(port, "/api/snapshot")["records"][0]["text"], "retry succeeded")


if __name__ == "__main__":
    unittest.main()
