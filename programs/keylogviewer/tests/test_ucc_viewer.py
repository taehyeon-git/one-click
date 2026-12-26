"""Integration checks for incremental SQLite playback and its local HTTP API."""

from __future__ import annotations

from contextlib import closing, redirect_stderr, redirect_stdout
import hashlib
from http.client import HTTPConnection
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

from ucc_viewer.server import (
    SQLiteContentSource, SQLiteSource, ViewerError, create_server,
    feed_demo, ipv4_host, load_source, main, prepare_demo,
)


class DatabaseFixture(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="ucc-viewer-test-")
        self.addCleanup(self.temporary.cleanup)
        self.database = Path(self.temporary.name) / "source.sqlite"
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute(
                "CREATE TABLE records (id INTEGER PRIMARY KEY AUTOINCREMENT, "
                "text TEXT NOT NULL, created_at TEXT, session_id TEXT)"
            )

    def insert(self, text, *, record_id=None, timestamp="2026-12-24T09:00:00Z", session="demo-01"):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute(
                "INSERT INTO records (id, text, created_at, session_id) VALUES (?, ?, ?, ?)",
                (record_id, text, timestamp, session),
            )

    def source(self, **options):
        source = SQLiteSource(self.database, label="Test records", **options)
        source.validate()
        return source


class SQLiteSourceTests(DatabaseFixture):
    def test_incremental_paging_preserves_order_and_never_repeats_rows(self):
        self.insert("third", record_id=30)
        self.insert("first", record_id=10)
        self.insert("second", record_id=20)
        source = self.source()

        first = source.read_events(0, 2)
        self.assertEqual([row["id"] for row in first["records"]], ["10", "20"])
        self.assertEqual(first["cursor"], "20")
        self.assertTrue(first["has_more"])
        self.assertEqual(first["total"], 3)
        self.assertEqual(first["latest_id"], "30")

        second = source.read_events(int(first["cursor"]), 2)
        self.assertEqual([row["text"] for row in second["records"]], ["third"])
        self.assertEqual(second["cursor"], "30")
        self.assertFalse(second["has_more"])

        empty = source.read_events(int(second["cursor"]), 2)
        self.assertEqual(empty["records"], [])
        self.assertEqual(empty["cursor"], "30")
        self.assertFalse(empty["has_more"])

    def test_existing_source_observes_later_committed_insert(self):
        source = self.source()
        self.assertEqual(source.read_events(0, 10)["records"], [])
        self.insert("처음 저장한 기록")
        first = source.read_events(0, 10)
        self.insert("다음에 저장한 기록")
        second = source.read_events(int(first["cursor"]), 10)
        self.assertEqual([row["text"] for row in second["records"]], ["다음에 저장한 기록"])
        self.assertEqual(second["total"], 2)

    def test_text_and_large_integer_ids_are_lossless(self):
        text = "한글 자모 한 / 👨‍👩‍👧‍👦 / e\u0301\n<script>literal text</script>\t끝"
        record_id = 9_007_199_254_740_993
        self.insert(text, record_id=record_id, timestamp=None, session=None)
        result = self.source().read_events(0, 10)
        self.assertEqual(result["records"][0], {
            "id": str(record_id), "text": text, "created_at": None, "session_id": None,
        })
        self.assertEqual(result["cursor"], str(record_id))
        self.assertEqual(result["latest_id"], str(record_id))

    def test_reading_leaves_database_bytes_unchanged(self):
        self.insert("Keep the source intact.")
        before = hashlib.sha256(self.database.read_bytes()).digest()
        source = self.source()
        source.read_events(0, 100)
        source.read_events(1, 100)
        self.assertEqual(hashlib.sha256(self.database.read_bytes()).digest(), before)

    def test_connection_cannot_write_even_if_query_only_is_disabled(self):
        with closing(self.source().connect()) as connection:
            connection.execute("PRAGMA query_only = OFF")
            with self.assertRaises(sqlite3.OperationalError):
                connection.execute("INSERT INTO records (text) VALUES ('must not be saved')")
        self.assertEqual(self.source().read_events(0, 10)["total"], 0)

    def test_missing_database_is_rejected_without_creating_a_file(self):
        missing = Path(self.temporary.name) / "does-not-exist.sqlite"
        with self.assertRaises(ViewerError):
            SQLiteSource(missing).validate()
        self.assertFalse(missing.exists())

    def test_identifiers_cannot_add_sql(self):
        for options in (
            {"table": 'records; DROP TABLE records'},
            {"id_column": 'id" DESC --'},
            {"text_column": "text, id"},
            {"time_column": "created_at)"},
            {"session_column": "session_id --"},
        ):
            with self.subTest(options=options), self.assertRaises(ViewerError):
                self.source(**options)
        self.assertEqual(self.source().read_events(0, 10)["total"], 0)

    def test_optional_metadata_columns_need_not_exist(self):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("CREATE TABLE messages (sequence INTEGER PRIMARY KEY, body TEXT)")
            connection.execute("INSERT INTO messages VALUES (1, '메타데이터 없는 본문')")
        source = self.source(
            table="messages", id_column="sequence", text_column="body",
            time_column=None, session_column=None,
        )
        self.assertEqual(source.read_events(0, 10)["records"], [{
            "id": "1", "text": "메타데이터 없는 본문", "created_at": None, "session_id": None,
        }])

    def test_ambiguous_or_noninteger_primary_keys_are_rejected(self):
        schemas = {
            "text_keys": "id TEXT PRIMARY KEY, text TEXT",
            "composite_keys": "id INTEGER, part INTEGER, text TEXT, PRIMARY KEY (id, part)",
            "no_primary_key": "id INTEGER, text TEXT",
        }
        with closing(sqlite3.connect(self.database)) as connection, connection:
            for table, schema in schemas.items():
                connection.execute(f"CREATE TABLE {table} ({schema})")
        for table in schemas:
            with self.subTest(table=table), self.assertRaises(ViewerError):
                self.source(table=table, time_column=None, session_column=None)

    def test_nonpositive_existing_ids_are_rejected(self):
        self.insert("Cannot be reached from cursor zero", record_id=0)
        with self.assertRaises(ViewerError):
            self.source()


class SQLiteContentSnapshotTests(DatabaseFixture):
    def setUp(self):
        super().setUp()
        # No primary-key constraint: the adapter must check the actual stable IDs.
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("CREATE TABLE keylogger (id, content TEXT)")

    def execute(self, sql, parameters=()):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute(sql, parameters)

    def content_source(self):
        source = SQLiteContentSource(self.database)
        source.validate()
        return source

    def test_same_id_updates_are_visible_in_consecutive_snapshots(self):
        self.execute("INSERT INTO keylogger VALUES (?, ?)", (1, "안녕"))
        source = self.content_source()
        before = source.read_snapshot()
        self.execute("UPDATE keylogger SET content = content || ? WHERE id = ?", ("하세요 👨‍👩‍👧‍👦\n다음 줄", 1))
        after = source.read_snapshot()
        self.assertEqual(before["records"][0]["text"], "안녕")
        self.assertEqual(after["records"], [{
            "id": "1", "text": "안녕하세요 👨‍👩‍👧‍👦\n다음 줄",
            "created_at": None, "session_id": None,
        }])
        self.assertEqual(after["total"], 1)

    def test_replacement_shortening_and_empty_content_remain_visible(self):
        self.execute("INSERT INTO keylogger VALUES (?, ?)", (8, "기존에 저장되어 있던 긴 내용"))
        source = self.content_source()
        for text in ("전혀 다른 문장", "짧게", ""):
            with self.subTest(text=text):
                self.execute("UPDATE keylogger SET content = ? WHERE id = ?", (text, 8))
                self.assertEqual(source.read_snapshot()["records"][0]["text"], text)

    def test_unicode_text_ids_and_content_are_preserved(self):
        self.execute("INSERT INTO keylogger VALUES (?, ?)", ("사용자-나", "e\u0301 · 한"))
        self.execute("INSERT INTO keylogger VALUES (?, ?)", ("사용자-가", "<script>문자 그대로</script>"))
        source = self.content_source()
        records = source.read_snapshot()["records"]
        self.assertEqual([record["id"] for record in records], ["사용자-가", "사용자-나"])
        self.assertEqual([record["text"] for record in records], ["<script>문자 그대로</script>", "e\u0301 · 한"])

    def test_duplicate_null_or_serialization_colliding_ids_are_rejected(self):
        for ids in (("same", "same"), (None,), (1, "1")):
            with self.subTest(ids=ids):
                self.execute("DELETE FROM keylogger")
                for record_id in ids:
                    self.execute("INSERT INTO keylogger VALUES (?, ?)", (record_id, "sample"))
                with self.assertRaises(ViewerError):
                    self.content_source().read_snapshot()

    def test_nontext_content_is_an_explicit_error(self):
        for content in (None, b"binary content"):
            with self.subTest(content=content):
                self.execute("DELETE FROM keylogger")
                self.execute("INSERT INTO keylogger VALUES (?, ?)", (1, content))
                with self.assertRaises(ViewerError):
                    self.content_source().read_snapshot()

    def test_row_limit_fails_explicitly_instead_of_returning_a_partial_snapshot(self):
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.executemany("INSERT INTO keylogger VALUES (?, ?)", ((i, f"record {i}") for i in range(1, 201)))
        source = self.content_source()
        self.assertEqual(len(source.read_snapshot()["records"]), 200)
        self.execute("INSERT INTO keylogger VALUES (?, ?)", (201, "would otherwise be missed"))
        with self.assertRaises(ViewerError):
            source.read_snapshot()


class ConfigurationAndDemoTests(DatabaseFixture):
    def test_bom_config_resolves_database_relative_to_config_file(self):
        self.insert("설정 파일 기준 상대 경로")
        config_directory = Path(self.temporary.name) / "설정 폴더"
        config_directory.mkdir()
        config_path = config_directory / "viewer.json"
        config_path.write_text(json.dumps({
            "database": "../source.sqlite", "table": "records",
            "id_column": "id", "text_column": "text",
            "time_column": "created_at", "session_column": "session_id",
            "source_label": "테스트 기록",
        }, ensure_ascii=False), encoding="utf-8-sig")
        source = load_source(config_path)
        self.assertEqual(source.database, self.database.resolve())
        self.assertEqual(source.label, "테스트 기록")
        self.assertEqual(source.read_snapshot()["records"][0]["text"], "설정 파일 기준 상대 경로")

    def test_read_only_uri_handles_spaces_unicode_and_hash_in_database_path(self):
        directory = Path(self.temporary.name) / "자료 # DB"
        directory.mkdir()
        database = directory / "샘플 데이터.sqlite"
        with closing(sqlite3.connect(database)) as connection, connection:
            connection.execute("CREATE TABLE keylogger (id INTEGER PRIMARY KEY, content TEXT)")
            connection.execute("INSERT INTO keylogger VALUES (1, ?)", ("유니코드 경로",))
        source = SQLiteContentSource(database)
        source.validate()
        self.assertEqual(source.read_snapshot()["records"][0]["text"], "유니코드 경로")

    def test_demo_feeder_updates_existing_id_and_releases_handles_on_stop(self):
        database = Path(self.temporary.name) / "demo.sqlite"
        source = prepare_demo(database)
        initial = source.read_snapshot()["records"][0]
        stop = threading.Event()
        producer = threading.Thread(target=feed_demo, args=(database, stop, 0.02))
        producer.start()
        try:
            deadline = time.monotonic() + 2
            updated = initial
            while updated["text"] == initial["text"] and time.monotonic() < deadline:
                stop.wait(0.01)
                updated = source.read_snapshot()["records"][0]
            self.assertEqual(updated["id"], initial["id"])
            self.assertTrue(updated["text"].startswith(initial["text"]))
            self.assertGreater(len(updated["text"]), len(initial["text"]))
        finally:
            stop.set()
            producer.join(timeout=5)
        self.assertFalse(producer.is_alive())
        # Windows refuses this removal if a writer or reader leaked its handle.
        database.unlink()


class HTTPViewerTests(DatabaseFixture):
    def setUp(self):
        super().setUp()
        self.insert("HTTP에서도 한글이 유지됩니다.")
        self.httpd = create_server(self.source(), port=0, mode="sqlite")
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)

    def get_json(self, path):
        with urlopen(self.base + path, timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertIn("application/json", response.headers["Content-Type"])
            return json.loads(response.read())

    def test_http_config_and_events(self):
        self.assertEqual(self.httpd.server_address[0], "127.0.0.1")
        config = self.get_json("/api/config")
        self.assertEqual(config["mode"], "sqlite")
        self.assertEqual(config["tracking"], "content_append")
        self.assertEqual(config["table"], "records")
        self.assertGreater(config["poll_interval_ms"], 0)
        self.assertNotIn(str(self.database), config.values())
        result = self.get_json("/api/events?after=0&limit=1")
        self.assertEqual(result["records"][0]["text"], "HTTP에서도 한글이 유지됩니다.")
        self.assertEqual(result["cursor"], "1")

    def test_http_snapshot_reflects_updates_to_existing_rows(self):
        before = self.get_json("/api/snapshot")
        self.assertEqual(before["records"][0]["text"], "HTTP에서도 한글이 유지됩니다.")
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("UPDATE records SET text = text || ? WHERE id = 1", (" 추가된 내용",))
        after = self.get_json("/api/snapshot")
        self.assertEqual(after["records"][0]["id"], "1")
        self.assertEqual(after["records"][0]["text"], "HTTP에서도 한글이 유지됩니다. 추가된 내용")
        self.assertEqual(after["total"], 1)

    def test_static_assets_are_served_locally(self):
        for route, content_type in (
            ("/", "text/html"), ("/app.css", "text/css"), ("/app.js", "javascript"),
            ("/replay-keys.js", "javascript"),
            ("/skull-emblem.png", "image/png"),
        ):
            with self.subTest(route=route), urlopen(self.base + route, timeout=5) as response:
                self.assertEqual(response.status, 200)
                self.assertIn(content_type, response.headers["Content-Type"])
                self.assertGreater(len(response.read()), 50)

    def test_invalid_parameters_are_client_errors(self):
        for query in (
            "after=-1", "after=not-an-id", "after=1.5", "limit=0", "limit=-1",
            "limit=not-a-number", "limit=1000000", "after=9223372036854775808",
        ):
            with self.subTest(query=query), self.assertRaises(HTTPError) as caught:
                urlopen(self.base + "/api/events?" + query, timeout=5)
            self.assertEqual(caught.exception.code, 400)

    def test_static_routes_cannot_read_other_workspace_files(self):
        for route in ("/README.md", "/../README.md", "/%2e%2e/README.md", "/missing"):
            with self.subTest(route=route), self.assertRaises(HTTPError) as caught:
                urlopen(self.base + route, timeout=5)
            self.assertEqual(caught.exception.code, 404)


    def test_loopback_host_headers_work_and_arbitrary_hosts_are_forbidden(self):
        port = self.httpd.server_address[1]
        for host, expected_status in (
            (f"localhost:{port}", 200),
            (f"127.0.0.1:{port}", 200),
            (f"example.invalid:{port}", 403),
            (f"localhost.example.invalid:{port}", 403),
            (f"192.0.2.55:{port}", 403),
            (f"0.0.0.0:{port}", 403),
            (f"example.invalid@127.0.0.1:{port}", 403),
            ("127.0.0.1:invalid", 403),
        ):
            with self.subTest(host=host), closing(HTTPConnection("127.0.0.1", port, timeout=5)) as connection:
                connection.request("GET", "/api/config", headers={"Host": host})
                response = connection.getresponse()
                self.assertEqual(response.status, expected_status)
                response.read()


class BindAddressTests(DatabaseFixture):
    def test_custom_loopback_binding_accepts_its_actual_socket_address(self):
        # Keep this test entirely on loopback; never expose a test server to the LAN.
        server = create_server(self.source(), port=0, host="127.0.0.2")
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            self.assertEqual(server.server_address[0], "127.0.0.2")
            for host, expected_status in (("127.0.0.2", 200), ("127.0.0.3", 403), ("example.invalid", 403)):
                with self.subTest(host=host), closing(HTTPConnection("127.0.0.2", server.server_address[1], timeout=5)) as connection:
                    connection.request("GET", "/api/snapshot", headers={"Host": f"{host}:{server.server_address[1]}"})
                    response = connection.getresponse()
                    self.assertEqual(response.status, expected_status)
                    response.read()
        finally:
            server.shutdown()
            server.server_close()
            thread.join(timeout=5)

    def test_ipv4_address_validation_rejects_hostnames_ipv6_and_invalid_addresses(self):
        for host in ("127.0.0.1", "0.0.0.0", "192.168.56.101"):
            with self.subTest(host=host):
                self.assertEqual(ipv4_host(host), host)
        for host in ("localhost", "example.invalid", "::1", "192.168.1.999", "127.0.0.1/8", ""):
            with self.subTest(host=host), self.assertRaises(ViewerError):
                create_server(self.source(), host=host)

    def test_cli_rejects_invalid_host_before_opening_any_server(self):
        for host in ("localhost", "::1", "192.168.1.999"):
            with self.subTest(host=host), patch("sys.argv", ["ucc_viewer", "--host", host]), \
                    patch("ucc_viewer.server.create_server") as factory, redirect_stderr(io.StringIO()) as errors:
                with self.assertRaises(SystemExit) as caught:
                    main()
                self.assertEqual(caught.exception.code, 2)
                self.assertIn("IPv4", errors.getvalue())
                factory.assert_not_called()

    def test_cli_keeps_port_range_validation(self):
        for port in ("0", "65536"):
            with self.subTest(port=port), patch("sys.argv", ["ucc_viewer", "--host", "0.0.0.0", "--port", port]), \
                    patch("ucc_viewer.server.create_server") as factory, redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as caught:
                    main()
                self.assertEqual(caught.exception.code, 2)
                factory.assert_not_called()

    def test_cli_passes_bind_address_and_prints_usable_access_instructions(self):
        cases = (
            ([], "127.0.0.1", "http://127.0.0.1:8765"),
            (["--host", "0.0.0.0"], "0.0.0.0", "http://<VM의 IPv4 주소>:8765"),
            (["--host", "192.168.56.101"], "192.168.56.101", "http://192.168.56.101:8765"),
        )
        for options, expected_host, expected_url in cases:
            argv = ["ucc_viewer", "--db", str(self.database), *options]
            with self.subTest(host=expected_host), patch("sys.argv", argv), \
                    patch("ucc_viewer.server.create_server") as factory, redirect_stdout(io.StringIO()) as output:
                factory.return_value.serve_forever.side_effect = KeyboardInterrupt
                main()
                self.assertEqual(factory.call_args.kwargs["host"], expected_host)
                self.assertEqual(factory.call_args.kwargs["mode"], "sqlite")
                self.assertIn(expected_url, output.getvalue())
                self.assertIn("Mode: read-only SQLite", output.getvalue())
                self.assertNotIn("http://0.0.0.0", output.getvalue())
                if expected_host == "192.168.56.101":
                    self.assertNotIn("http://127.0.0.1", output.getvalue())
                factory.return_value.server_close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
