"""Read SQLite content snapshots for a local UCC record replay screen."""

from __future__ import annotations

import argparse
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import AddressValueError, IPv4Address
import json
from pathlib import Path
import re
import sqlite3
import tempfile
import threading
from urllib.parse import parse_qs, urlsplit

STATIC = Path(__file__).resolve().parent / "static"
MAX_ID = 2**63 - 1
MAX_BATCH = 100


class ViewerError(Exception):
    """An actionable viewer configuration or data error."""


def identifier(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", value):
        raise ViewerError("테이블·컬럼명은 영문, 숫자, 밑줄로 지정하고 숫자로 시작하지 마세요.")
    return '"' + value + '"'


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def ipv4_host(value: str) -> str:
    try:
        return str(IPv4Address(value))
    except (AddressValueError, TypeError) as exc:
        raise ViewerError("host에는 IPv4 주소를 입력하세요. 예: 127.0.0.1, 0.0.0.0, VM의 IPv4 주소") from exc


class SQLiteSource:
    def __init__(
        self,
        database: Path,
        table: str = "records",
        id_column: str = "id",
        text_column: str = "text",
        time_column: str | None = "created_at",
        session_column: str | None = "session_id",
        label: str | None = None,
    ):
        self.database = Path(database).expanduser().resolve()
        self.table = table
        self.id_column = id_column
        self.text_column = text_column
        self.time_column = time_column
        self.session_column = session_column
        self.label = label or table
        for name in (table, id_column, text_column, time_column, session_column):
            if name is not None:
                identifier(name)
        if not isinstance(self.label, str) or not self.label.strip():
            raise ViewerError("source_label은 비어 있지 않은 문자열이어야 합니다.")

    def connect(self) -> sqlite3.Connection:
        if not self.database.is_file():
            raise ViewerError("DB 파일을 찾을 수 없습니다. 설정 파일의 database 경로를 확인하세요.")
        connection = sqlite3.connect(self.database.as_uri() + "?mode=ro", uri=True, timeout=2)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA query_only = ON")
        return connection

    def validate(self) -> None:
        with closing(self.connect()) as connection:
            columns = connection.execute(f"PRAGMA table_info({identifier(self.table)})").fetchall()
            by_name = {row["name"]: row for row in columns}
            needed = [self.id_column, self.text_column, self.time_column, self.session_column]
            if any(name is not None and name not in by_name for name in needed):
                raise ViewerError("테이블 또는 컬럼이 없습니다. DB와 컬럼 매핑을 확인하세요.")
            primary = [row for row in columns if row["pk"]]
            if (len(primary) != 1 or primary[0]["name"] != self.id_column
                    or primary[0]["type"].upper() != "INTEGER"):
                raise ViewerError("순서 컬럼은 단일 INTEGER PRIMARY KEY여야 합니다.")
            bad_id = connection.execute(
                f"SELECT 1 FROM {identifier(self.table)} "
                f"WHERE {identifier(self.id_column)} IS NULL OR {identifier(self.id_column)} <= 0 LIMIT 1"
            ).fetchone()
            if bad_id:
                raise ViewerError("기록 ID는 1 이상이어야 합니다. 계속 증가하는 ID를 사용하세요.")

    def read_events(self, after: int, limit: int) -> dict:
        if not isinstance(after, int) or not 0 <= after <= MAX_ID:
            raise ViewerError("after는 0 이상의 SQLite 정수 ID여야 합니다.")
        if not isinstance(limit, int) or not 1 <= limit <= MAX_BATCH:
            raise ViewerError(f"limit은 1~{MAX_BATCH}여야 합니다.")
        def optional(name: str | None) -> str:
            return identifier(name) if name else "NULL"

        with closing(self.connect()) as connection:
            # The batch and counters describe the same snapshot, even during writes.
            connection.execute("BEGIN")
            rows = connection.execute(
                f"SELECT {identifier(self.id_column)} AS id, "
                f"{identifier(self.text_column)} AS text, "
                f"{optional(self.time_column)} AS created_at, "
                f"{optional(self.session_column)} AS session_id "
                f"FROM {identifier(self.table)} WHERE {identifier(self.id_column)} > ? "
                f"ORDER BY {identifier(self.id_column)} ASC LIMIT ?",
                (after, limit + 1),
            ).fetchall()
            counters = connection.execute(
                f"SELECT COUNT(*) AS total, COALESCE(MAX({identifier(self.id_column)}), 0) AS latest "
                f"FROM {identifier(self.table)}"
            ).fetchone()
            records = []
            for row in rows[:limit]:
                if not isinstance(row["text"], str):
                    raise ViewerError("본문 컬럼에는 NULL이나 바이너리 대신 문자열을 저장해 주세요.")
                records.append({
                    "id": str(row["id"]),
                    "text": row["text"],
                    "created_at": str(row["created_at"]) if row["created_at"] is not None else None,
                    "session_id": str(row["session_id"]) if row["session_id"] is not None else None,
                })
            return {
                "records": records,
                "cursor": records[-1]["id"] if records else str(after),
                "has_more": len(rows) > limit,
                "total": counters["total"],
                "latest_id": str(counters["latest"]),
                "now": utc_now(),
            }

    def read_snapshot(self) -> dict:
        def optional(name: str | None) -> str:
            return identifier(name) if name else "NULL"

        with closing(self.connect()) as connection:
            rows = connection.execute(
                f"SELECT {identifier(self.id_column)} AS id, "
                f"{identifier(self.text_column)} AS text, "
                f"{optional(self.time_column)} AS created_at, "
                f"{optional(self.session_column)} AS session_id "
                f"FROM {identifier(self.table)} ORDER BY {identifier(self.id_column)} ASC LIMIT 201"
            ).fetchall()
        if len(rows) > 200:
            raise ViewerError("촬영용 뷰어는 최대 200개 ID를 표시합니다. 촬영할 기록만 담은 DB 또는 뷰를 지정하세요.")
        records = []
        seen = set()
        for row in rows:
            if not isinstance(row["id"], (int, str)) or str(row["id"]) == "":
                raise ViewerError("id에는 비어 있지 않은 정수 또는 문자열이 필요합니다.")
            record_id = str(row["id"])
            if record_id in seen:
                raise ViewerError("중복 id가 있습니다. 각 기록은 고유한 id를 사용해야 합니다.")
            if not isinstance(row["text"], str):
                raise ViewerError("content에는 NULL이나 바이너리 대신 문자열이 필요합니다.")
            seen.add(record_id)
            records.append({
                "id": record_id, "text": row["text"],
                "created_at": str(row["created_at"]) if row["created_at"] is not None else None,
                "session_id": str(row["session_id"]) if row["session_id"] is not None else None,
            })
        return {"records": records, "total": len(records), "now": utc_now()}


class SQLiteContentSource(SQLiteSource):
    def __init__(self, database: Path, table="keylogger", id_column="id", text_column="content",
                 time_column=None, session_column=None, label=None):
        super().__init__(database, table, id_column, text_column, time_column, session_column, label)

    def validate(self) -> None:
        with closing(self.connect()) as connection:
            columns = connection.execute(f"PRAGMA table_info({identifier(self.table)})").fetchall()
            names = {row["name"] for row in columns}
            needed = [self.id_column, self.text_column, self.time_column, self.session_column]
            if any(name is not None and name not in names for name in needed):
                raise ViewerError("테이블 또는 컬럼이 없습니다. DB와 컬럼 매핑을 확인하세요.")
        self.read_snapshot()


def load_source(config_path: Path) -> SQLiteSource:
    path = config_path.expanduser().resolve()
    try:
        config = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as exc:
        raise ViewerError("설정 JSON을 읽을 수 없습니다. 경로와 문법을 확인하세요.") from exc
    if not isinstance(config, dict):
        raise ViewerError("설정 파일은 JSON 객체여야 합니다.")
    allowed = {"database", "table", "id_column", "text_column", "time_column", "session_column", "source_label"}
    if set(config) - allowed:
        raise ViewerError("알 수 없는 설정 항목: " + ", ".join(sorted(set(config) - allowed)))
    database = config.get("database")
    if not isinstance(database, str) or not database.strip():
        raise ViewerError("설정에 database 파일 경로를 지정하세요.")
    for key in ("table", "id_column", "text_column"):
        if key in config and not isinstance(config[key], str):
            raise ViewerError(f"{key}는 문자열이어야 합니다.")
    db_path = Path(database).expanduser()
    if not db_path.is_absolute():
        db_path = path.parent / db_path
    mapping = {key: value for key, value in config.items() if key not in {"database", "source_label"}}
    source = SQLiteContentSource(db_path, label=config.get("source_label"), **mapping)
    source.validate()
    return source


def create_server(source: SQLiteSource, port: int = 0, mode: str = "sqlite",
                  host: str = "127.0.0.1") -> ThreadingHTTPServer:
    host = ipv4_host(host)
    source.validate()

    class Handler(BaseHTTPRequestHandler):
        def setup(self) -> None:
            super().setup()
            self.connection.settimeout(5)

        def log_message(self, format: str, *args) -> None:
            # Polled records and local database paths are not written to access logs.
            pass

        def send_body(self, code: int, body: bytes, content_type: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'")
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def send_json(self, code: int, payload: dict) -> None:
            self.send_body(code, json.dumps(payload, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def do_GET(self) -> None:
            # Allow the address actually used to reach this socket, not arbitrary domains.
            host_headers = self.headers.get_all("Host", [])
            hostname = None
            try:
                if len(host_headers) == 1:
                    authority = urlsplit("//" + host_headers[0])
                    if (authority.username is None and authority.password is None
                            and not authority.path and not authority.query and not authority.fragment
                            and (authority.port is None or 1 <= authority.port <= 65535)):
                        hostname = authority.hostname
            except ValueError:
                pass
            local_address = self.connection.getsockname()[0]
            if hostname not in {"127.0.0.1", "localhost", "::1", local_address}:
                self.send_json(403, {"error": "서버를 실행한 VM/컴퓨터의 IP 주소 또는 서버가 안내한 접속 주소를 사용하세요."})
                return
            route = urlsplit(self.path)
            if route.path == "/api/config":
                self.send_json(200, {
                    "mode": mode, "source_label": source.label, "table": source.table,
                    "tracking": "content_append",
                    "poll_interval_ms": 1000, "typing_interval_ms": 45,
                    "start_from": "beginning", "batch_limit": MAX_BATCH, "max_queued_records": 500,
                })
                return
            if route.path == "/api/snapshot":
                try:
                    self.send_json(200, source.read_snapshot())
                except ViewerError as exc:
                    self.send_json(503, {"error": str(exc)})
                except (sqlite3.Error, OSError):
                    self.send_json(503, {"error": "DB를 읽을 수 없습니다. 연결과 테이블 상태를 확인하세요. 자동으로 재시도합니다."})
                return
            if route.path == "/api/events":
                query = parse_qs(route.query, keep_blank_values=True)
                try:
                    if set(query) - {"after", "limit"} or any(len(v) != 1 for v in query.values()):
                        raise ViewerError("after와 limit을 각각 한 번만 지정하세요.")
                    values = [query.get("after", ["0"])[0], query.get("limit", [str(MAX_BATCH)])[0]]
                    if any(not re.fullmatch(r"[0-9]{1,19}", value) for value in values):
                        raise ViewerError("after와 limit은 양의 정수 형식이어야 합니다.")
                    after, limit = map(int, values)
                    if after > MAX_ID or not 1 <= limit <= MAX_BATCH:
                        raise ViewerError("after 또는 limit이 허용 범위를 벗어났습니다.")
                except ViewerError as exc:
                    self.send_json(400, {"error": str(exc)})
                    return
                try:
                    self.send_json(200, source.read_events(after, limit))
                except ViewerError as exc:
                    self.send_json(503, {"error": str(exc)})
                except (sqlite3.Error, OSError):
                    self.send_json(503, {"error": "DB를 읽을 수 없습니다. 연결과 테이블 상태를 확인하세요. 자동으로 재시도합니다."})
                return
            static_routes = {
                "/": ("index.html", "text/html; charset=utf-8"),
                "/index.html": ("index.html", "text/html; charset=utf-8"),
                "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                "/replay-keys.js": ("replay-keys.js", "text/javascript; charset=utf-8"),
                "/app.css": ("app.css", "text/css; charset=utf-8"),
                "/skull-emblem.png": ("skull-emblem.png", "image/png"),
            }
            if route.path in static_routes:
                name, content_type = static_routes[route.path]
                try:
                    self.send_body(200, (STATIC / name).read_bytes(), content_type)
                except OSError:
                    self.send_json(500, {"error": "화면 파일을 찾을 수 없습니다."})
                return
            self.send_json(404, {"error": "페이지를 찾을 수 없습니다."})

    server = ThreadingHTTPServer((host, port), Handler)
    # Wait for readers to close their SQLite handles before deleting a demo DB on Windows.
    server.daemon_threads = False
    return server


DEMO_TEXT = (
    "지금 입력한 문장이 화면에 남고 있습니다.",
    "오타를 고치능[BACKSPACE]는 모습도 재생합니다.",
    "DB에 새 기록이 추가되면, 화면에 한 글자씩 나타납니다.",
    "한 줄의 기록이 화면에 도착하기까지.\n저장 → 확인 → 재생.",
    "띄어쓰기와 줄바꿈도 원문 그대로 표시됩니다.\n두 번째 줄도 차례대로 입력됩니다.",
    "[shift][space]dkssudgktpdy[shift][space] / ENGLISH / 👩‍💻",
    "촬영 준비 완료. 화면 속 기록은 계속 쌓이고 있습니다.",
    "문장은 지워져도, 키 입력 기록은 남습니다.\n안녕하새[BACKSPACE]세요.",
)


def prepare_demo(path: Path) -> SQLiteContentSource:
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE keylogger (id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL)")
        connection.execute("INSERT INTO keylogger (content) VALUES (?)", (DEMO_TEXT[0],))
        connection.commit()
    return SQLiteContentSource(path, label="test.db / keylogger")


def feed_demo(path: Path, stop: threading.Event, interval: float) -> None:
    index = 1
    record_id = 1
    while not stop.wait(interval):
        with closing(sqlite3.connect(path, timeout=2)) as connection:
            if index % len(DEMO_TEXT) == 0:
                # Reuse a small number of demo IDs so an unattended preview stays bounded.
                record_id = 1 + (record_id % 3)
                connection.execute("INSERT OR REPLACE INTO keylogger (id, content) VALUES (?, ?)",
                                   (record_id, DEMO_TEXT[0]))
            else:
                connection.execute("UPDATE keylogger SET content = content || ? WHERE id = ?",
                                   ("\n" + DEMO_TEXT[index % len(DEMO_TEXT)], record_id))
            connection.commit()
        index += 1


def main() -> None:
    parser = argparse.ArgumentParser(description="UCC용 DB 기록 재생 화면 (로컬 실행)")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--demo", action="store_true", help="임시 SQLite DB에 샘플 기록을 계속 추가")
    modes.add_argument("--db", type=Path, help="test.db 경로 (keylogger.id / keylogger.content 사용)")
    modes.add_argument("--config", type=Path, help="SQLite DB·컬럼 매핑 JSON")
    parser.add_argument("--host", default="127.0.0.1",
                        help="바인딩할 IPv4 주소. 기본 127.0.0.1; VM 밖에서 접속하려면 0.0.0.0 또는 VM IP")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--demo-interval", type=float, default=4.0, help="샘플 기록 추가 간격(초), 기본 4초")
    args = parser.parse_args()
    try:
        args.host = ipv4_host(args.host)
    except ViewerError as exc:
        parser.error(str(exc))
    if not 1 <= args.port <= 65535:
        parser.error("port는 1~65535여야 합니다.")
    if not 0.25 <= args.demo_interval <= 3600:
        parser.error("demo-interval은 0.25~3600초여야 합니다.")
    stop = threading.Event()
    temp = None
    producer = None
    server = None
    try:
        if args.config:
            source = load_source(args.config)
            mode = "sqlite"
        elif args.db:
            source = SQLiteContentSource(args.db, label="test.db / keylogger")
            mode = "sqlite"
        else:
            temp = tempfile.TemporaryDirectory(prefix="cosmo-ucc-")
            source = prepare_demo(Path(temp.name) / "sample.sqlite3")
            mode = "demo"
        server = create_server(source, port=args.port, mode=mode, host=args.host)
        if mode == "demo":
            producer = threading.Thread(target=feed_demo, args=(source.database, stop, args.demo_interval), daemon=True)
            producer.start()
        print("Mode: sample records" if mode == "demo" else "Mode: read-only SQLite", flush=True)
        if mode == "sqlite":
            print(f"DB: {source.database}", flush=True)
        if args.host == "0.0.0.0":
            print(f"이 VM/컴퓨터 내부 브라우저: http://127.0.0.1:{args.port}", flush=True)
            print(f"Windows/다른 컴퓨터 브라우저: http://<VM의 IPv4 주소>:{args.port}", flush=True)
            print("VM에서 hostname -I (Linux) 또는 ipconfig (Windows)로 IPv4 주소를 확인하세요.", flush=True)
            print("Windows 브라우저의 localhost는 Windows 자신을 가리킵니다.", flush=True)
        elif IPv4Address(args.host).is_loopback:
            print(f"이 VM/컴퓨터 내부 브라우저: http://{args.host}:{args.port}", flush=True)
            print("VM 밖에서 접속하려면 VM에서 --host 0.0.0.0 옵션으로 실행하세요.", flush=True)
        else:
            print(f"이 VM/컴퓨터 내부 브라우저: http://{args.host}:{args.port}", flush=True)
            print(f"Windows/다른 컴퓨터 브라우저: http://{args.host}:{args.port}", flush=True)
        print("Stop: Ctrl+C", flush=True)
        server.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        pass
    except (ViewerError, sqlite3.Error, OSError) as exc:
        parser.exit(1, f"실행 오류: {exc}\n")
    finally:
        stop.set()
        if producer:
            producer.join(timeout=5)
        if server:
            server.server_close()
        if temp:
            temp.cleanup()


if __name__ == "__main__":
    main()
