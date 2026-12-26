"""Windowed Windows launcher; HTTP and SQLite work never runs on the Tk thread.

Test interface: LaunchConfig, validate_inputs, ServerController.start/stop/join.
Controller events are plain dictionaries on ``events``; tests may use port=0
on loopback. LauncherApp accepts auto_start=False for isolated GUI tests.
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass, replace
import errno
from ipaddress import IPv4Address
import os
from pathlib import Path
import queue
import sqlite3
import threading
import tkinter as tk
from tkinter import messagebox
import webbrowser

from .server import SQLiteContentSource, ViewerError, create_server, ipv4_host


DEFAULT_DB = Path(r"C:\root\cosmohacks\test.db")
DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 8765
TITLE = "HACKER'S MONITOR"


@dataclass(frozen=True)
class LaunchConfig:
    database: Path
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT


def validate_inputs(database: str | Path, host: str, port: str | int,
                    *, allow_ephemeral: bool = False) -> LaunchConfig:
    if not str(database).strip():
        raise ViewerError("DB 파일 경로가 비어 있습니다.")
    database_path = Path(database).expanduser().resolve()
    host = ipv4_host(str(host).strip())
    try:
        if isinstance(port, bool) or (isinstance(port, str) and not port.strip().isdigit()):
            raise ValueError
        number = int(port)
        if isinstance(port, float) and number != port:
            raise ValueError
    except (TypeError, ValueError, OverflowError) as exc:
        raise ViewerError("포트는 1~65535의 숫자여야 합니다.") from exc
    if not (0 if allow_ephemeral else 1) <= number <= 65535:
        raise ViewerError("포트는 1~65535 범위여야 합니다.")
    return LaunchConfig(database_path, host, number)


def browser_url(host: str, port: int) -> str:
    address = "127.0.0.1" if IPv4Address(host).is_unspecified else host
    return f"http://{address}:{port}/"


def describe_error(exc: Exception, config: LaunchConfig) -> str:
    if isinstance(exc, FileNotFoundError):
        return f"DB 파일을 찾을 수 없습니다.\n{config.database}\n해당 위치에 DB 파일을 넣은 뒤 다시 시작하세요."
    if isinstance(exc, ViewerError):
        return str(exc)
    if isinstance(exc, sqlite3.DatabaseError):
        detail = str(exc).lower()
        if "locked" in detail or "busy" in detail:
            return "DB가 사용 중이라 읽을 수 없습니다. 잠시 뒤 다시 시작하세요."
        if "readonly" in detail or "unable to open" in detail or "permission" in detail:
            return "DB 파일을 읽을 수 없습니다. 파일 위치와 읽기 권한을 확인하세요."
        return "DB 파일이 손상되었거나 SQLite 파일이 아닙니다. 올바른 test.db 파일인지 확인하세요."
    if isinstance(exc, OSError):
        code = getattr(exc, "winerror", None) or exc.errno
        if code in {errno.EADDRINUSE, 10048}:
            return f"포트 {config.port}을(를) 이미 사용 중입니다. 기존 모니터 또는 해당 포트를 사용하는 프로그램을 종료한 뒤 다시 시작하세요."
        if code in {errno.EADDRNOTAVAIL, 10049}:
            return "실행 옵션의 IP가 이 PC에 할당되어 있지 않습니다. IP 옵션 없이 다시 실행하세요."
        if code in {errno.EACCES, errno.EPERM, 10013}:
            return "파일 또는 포트에 접근할 권한이 없습니다. DB 읽기 권한과 포트 사용 가능 여부를 확인하세요."
        return f"실행할 수 없습니다. 파일 경로와 IP·포트를 확인하세요.\n{exc}"
    return f"실행 중 오류가 발생했습니다.\n{type(exc).__name__}: {exc}"


class ServerController:
    """Tk-free lifecycle. The worker owns its server and closes all readers.

    A finite handle_request timeout lets stop() signal the owner without a
    shutdown-before-serve_forever race. ``stopped`` means server_close finished.
    """

    def __init__(self, *, server_factory=create_server):
        self.server_factory = server_factory
        self.events: queue.Queue[dict] = queue.Queue()
        self._lock = threading.Lock()
        self._state = "stopped"
        self._thread: threading.Thread | None = None
        self._stop = threading.Event()
        self._port: int | None = None
        self._url: str | None = None

    @property
    def state(self) -> str:
        with self._lock:
            return self._state

    @property
    def port(self) -> int | None:
        with self._lock:
            return self._port

    @property
    def url(self) -> str | None:
        with self._lock:
            return self._url

    def is_alive(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self, config: LaunchConfig) -> bool:
        config = validate_inputs(config.database, config.host, config.port, allow_ephemeral=True)
        with self._lock:
            if self._state != "stopped" or self.is_alive():
                return False
            self._state = "starting"
            self._port = None
            self._url = None
            self._stop = threading.Event()
            self._thread = threading.Thread(target=self._run, args=(config,),
                                            name="HackerMonitor-HTTP", daemon=False)
            try:
                self._thread.start()
            except Exception:
                self._state = "stopped"
                self._thread = None
                raise
        return True

    def stop(self) -> None:
        with self._lock:
            if self._state in {"starting", "running"}:
                self._state = "stopping"
                self._stop.set()

    def join(self, timeout: float | None = None) -> None:
        worker = self._thread
        if worker is not None and worker is not threading.current_thread():
            worker.join(timeout)

    def _run(self, config: LaunchConfig) -> None:
        server = None
        try:
            if self._stop.is_set():
                return
            if not config.database.is_file():
                raise FileNotFoundError(str(config.database))
            source = SQLiteContentSource(config.database, label=f"{config.database.name} / keylogger")
            server = self.server_factory(source, port=config.port, mode="sqlite", host=config.host)
            server.timeout = 0.2
            actual = replace(config, port=server.server_address[1])
            with self._lock:
                if self._stop.is_set():
                    return
                self._state = "running"
                self._port = actual.port
                self._url = browser_url(actual.host, actual.port)
            self.events.put({"type": "started", "config": actual, "port": actual.port, "url": self.url})
            while not self._stop.is_set():
                server.handle_request()
        except Exception as exc:
            self.events.put({"type": "error", "message": describe_error(exc, config)})
        finally:
            if server is not None:
                try:
                    server.server_close()
                except Exception as exc:
                    self.events.put({"type": "error", "message": f"서버 종료 중 오류가 발생했습니다.\n{exc}"})
            with self._lock:
                self._state = "stopped"
                self._port = None
                self._url = None
            self.events.put({"type": "stopped"})


class LauncherApp:
    BG = "#0c0809"
    PANEL = "#170d10"
    LINE = "#4b252e"
    TEXT = "#e1c9cf"
    MUTED = "#95757d"
    RED = "#db6f80"

    def __init__(self, root: tk.Tk, *, config: LaunchConfig | None = None,
                 controller: ServerController | None = None, auto_start: bool = True,
                 open_browser_on_start: bool = True):
        self.root = root
        self.controller = controller or ServerController()
        self.config = config or LaunchConfig(DEFAULT_DB)
        self.open_browser_on_start = open_browser_on_start
        self._closing = False
        self._last_error = False
        self._after_id = None
        root.title(TITLE)
        root.geometry("600x335")
        root.minsize(510, 315)
        root.configure(bg=self.BG)
        root.protocol("WM_DELETE_WINDOW", self.close)
        self.status_var = tk.StringVar(value="DB를 확인하고 서버를 시작합니다…")
        self._build_ui()
        self._poll_events()
        if auto_start:
            root.after(120, self.start)

    def _label(self, parent, text, **options):
        return tk.Label(parent, text=text, bg=self.BG, fg=self.MUTED,
                        font=("Malgun Gothic", 9), anchor="w", **options)

    def _button(self, parent, text, command, *, primary=False):
        return tk.Button(parent, text=text, command=command, font=("Malgun Gothic", 10),
                         bg="#572432" if primary else "#251219", fg=self.TEXT,
                         activebackground="#743343", activeforeground="#fff0f4",
                         disabledforeground="#674d55", relief="flat", bd=0,
                         padx=18, pady=10, cursor="hand2", takefocus=True,
                         highlightthickness=1, highlightbackground=self.LINE,
                         highlightcolor=self.RED)

    def _build_ui(self):
        content = tk.Frame(self.root, bg=self.BG)
        content.pack(fill="both", expand=True, padx=27, pady=23)
        tk.Label(content, text=TITLE, font=("Consolas", 22, "bold"), bg=self.BG,
                 fg="#d78b9a", anchor="w").pack(fill="x")
        tk.Label(content, text="DATABASE MONITOR  /  WINDOWS", font=("Consolas", 9),
                 bg=self.BG, fg="#784d59", anchor="w").pack(fill="x", pady=(4, 18))
        tk.Frame(content, height=1, bg=self.LINE).pack(fill="x", pady=(0, 17))
        self._label(content, "DB 파일 · 고정 경로").pack(fill="x")
        tk.Label(content, text=str(self.config.database), font=("Consolas", 11),
                 bg=self.PANEL, fg="#c6a2ac", anchor="w", padx=12, pady=12,
                 wraplength=510, justify="left").pack(fill="x", pady=(7, 0))
        actions = tk.Frame(content, bg=self.BG)
        actions.pack(fill="x", pady=(21, 15))
        self.start_button = self._button(actions, "다시 시작", self.start, primary=True)
        self.start_button.pack(side="left")
        self.stop_button = self._button(actions, "중지", self.stop)
        self.stop_button.pack(side="left", padx=(9, 0))
        self.browser_button = self._button(actions, "브라우저 열기", self.open_browser)
        self.browser_button.pack(side="right")
        self.status_label = tk.Label(content, textvariable=self.status_var, bg=self.BG,
                                     fg=self.MUTED, font=("Malgun Gothic", 9),
                                     anchor="nw", justify="left", wraplength=530)
        self.status_label.pack(fill="both", expand=True)
        self._set_controls()

    def get_config(self) -> LaunchConfig:
        return validate_inputs(self.config.database, self.config.host, self.config.port)

    def _status(self, text: str, *, error: bool = False):
        self.status_var.set(text)
        self.status_label.configure(fg=self.RED if error else self.MUTED)

    def _set_controls(self):
        state = self.controller.state
        editable = state == "stopped" and not self._closing
        self.start_button.configure(state="normal" if editable else "disabled")
        self.stop_button.configure(state="normal" if state in {"starting", "running"} and not self._closing else "disabled")
        self.browser_button.configure(state="normal" if state == "running" and not self._closing else "disabled")

    def start(self):
        if self._closing or self.controller.state != "stopped":
            return
        try:
            config = self.get_config()
            if not self.controller.start(config):
                return
        except Exception as exc:
            self._last_error = True
            self._status(str(exc), error=True)
            return
        self._last_error = False
        self._status("DB를 확인하고 서버를 시작하는 중입니다…")
        self._set_controls()

    def stop(self):
        self.controller.stop()
        self._status("서버와 DB 연결을 종료하는 중입니다…")
        self._set_controls()

    def open_browser(self):
        url = self.controller.url
        if not url or self.controller.state != "running":
            return
        def launch():
            try:
                if os.name == "nt":
                    os.startfile(url)
                elif not webbrowser.open(url):
                    raise OSError("기본 브라우저를 찾을 수 없습니다.")
            except Exception as exc:
                self.controller.events.put({"type": "warning", "message": f"브라우저를 열지 못했습니다.\n{exc}"})
        threading.Thread(target=launch, name="HackerMonitor-Browser", daemon=True).start()

    def _poll_events(self):
        while True:
            try:
                event = self.controller.events.get_nowait()
            except queue.Empty:
                break
            kind = event.get("type")
            if kind == "started" and not self._closing:
                self._status(f"실행 중 · 포트 {event['port']} · DB 읽기 전용")
                if self.open_browser_on_start and self.controller.state == "running":
                    self.open_browser()
            elif kind in {"error", "warning"} and not self._closing:
                self._last_error = True
                self._status(event["message"], error=True)
            elif kind == "stopped" and not self._closing and not self._last_error:
                self._status("중지됨 · 다시 시작할 수 있습니다.")
        self._set_controls()
        if self._closing and not self.controller.is_alive():
            self.root.destroy()
            return
        self._after_id = self.root.after(75, self._poll_events)

    def close(self):
        if self._closing:
            return
        self._closing = True
        self.controller.stop()
        self._status("서버 종료를 완료한 뒤 창을 닫습니다…")
        self._set_controls()


class _GUIArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        raise ViewerError(f"실행 옵션을 확인하세요.\n{message}")


def main(argv: list[str] | None = None) -> int:
    parser = _GUIArgumentParser(description=TITLE, add_help=False)
    parser.add_argument("--db", type=Path, help="명시적으로 지정한 DB 파일 (기본 고정 경로 대신 사용)")
    parser.add_argument("--host", help="바인딩할 IPv4 주소")
    parser.add_argument("--port", type=int, help="포트 번호")
    parser.add_argument("--start", action="store_true", help="자동 시작 (기본 동작; 이전 실행 옵션과 호환)")
    parser.add_argument("--no-browser", action="store_true", help="시작 시 브라우저 자동 열기 생략")
    parser.add_argument("--help", "-h", action="store_true")
    root = tk.Tk()
    root.withdraw()
    try:
        args = parser.parse_args(argv)
        if args.help:
            messagebox.showinfo(TITLE, parser.format_help(), parent=root)
            root.destroy()
            return 0
        config = LaunchConfig(args.db if args.db is not None else DEFAULT_DB,
                              args.host if args.host is not None else DEFAULT_HOST,
                              args.port if args.port is not None else DEFAULT_PORT)
        LauncherApp(root, config=config, auto_start=True, open_browser_on_start=not args.no_browser)
    except Exception as exc:
        messagebox.showerror(TITLE, str(exc), parent=root)
        root.destroy()
        return 2
    root.deiconify()
    root.mainloop()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
