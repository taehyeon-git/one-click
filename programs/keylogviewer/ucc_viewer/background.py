"""Windowless, read-only database server. No UI, browser, or exit control.

Tests can inject server_factory and mutex_factory into run/main and direct logs
to a temporary path. A server double may return from serve_forever normally.
"""

from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
from dataclasses import dataclass
import errno
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import sqlite3

from .server import SQLiteContentSource, ViewerError, create_server, ipv4_host


DEFAULT_DB = Path(r"C:\root\cosmohacks\test.db")
DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 8765
MUTEX_NAME = r"Local\HackerMonitorBackground"
ERROR_ALREADY_EXISTS = 183


@dataclass(frozen=True)
class BackgroundConfig:
    database: Path = DEFAULT_DB
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT


def default_log_path() -> Path:
    base = os.environ.get("LOCALAPPDATA")
    directory = Path(base) if base else Path.home() / "AppData" / "Local"
    return directory / "HackerMonitor" / "server.log"


class WindowsSessionMutex:
    """Retain a named object handle, without taking ownership of the mutex.

    Creation detects another instance in the same logon session. Since the
    initial-owner flag is False, only CloseHandle is needed; ReleaseMutex would
    be incorrect. No process is hidden or registered for automatic startup.
    """

    def __init__(self, name: str = MUTEX_NAME, *, kernel32=None):
        if kernel32 is None:
            if os.name != "nt":
                raise OSError("Windows named mutex requires Windows.")
            kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        self._kernel32 = kernel32
        self.name = name
        self._handle = None
        kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
        kernel32.CreateMutexW.restype = wintypes.HANDLE
        kernel32.GetLastError.argtypes = []
        kernel32.GetLastError.restype = wintypes.DWORD
        kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel32.CloseHandle.restype = wintypes.BOOL

    def acquire(self) -> bool:
        if self._handle is not None:
            return True
        if hasattr(ctypes, "set_last_error"):
            ctypes.set_last_error(0)
        handle = self._kernel32.CreateMutexW(None, False, self.name)
        code = self._kernel32.GetLastError()
        if not handle:
            raise OSError(code, "Windows 단일 실행 상태를 확인할 수 없습니다.")
        self._handle = handle
        if code == ERROR_ALREADY_EXISTS:
            self.close()
            return False
        return True

    def close(self) -> None:
        handle, self._handle = self._handle, None
        if handle is not None and not self._kernel32.CloseHandle(handle):
            raise OSError(self._kernel32.GetLastError(), "Windows 실행 상태 핸들을 닫을 수 없습니다.")


class _QuietRotatingFileHandler(RotatingFileHandler):
    def handleError(self, record):
        # A full/unwritable log disk must not produce stderr or UI output.
        pass


def _logger(path: Path) -> logging.Logger:
    path.parent.mkdir(parents=True, exist_ok=True)
    logger = logging.Logger("HackerMonitor.background", level=logging.INFO)
    logger.propagate = False
    handler = _QuietRotatingFileHandler(path, maxBytes=256 * 1024, backupCount=2,
                                      encoding="utf-8", delay=False)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    logger.addHandler(handler)
    return logger


def _close_logger(logger: logging.Logger) -> bool:
    closed = True
    for handler in list(logger.handlers):
        try:
            handler.close()
        except Exception:
            closed = False
        try:
            logger.removeHandler(handler)
        except Exception:
            closed = False
    return closed


def _log_error(logger: logging.Logger, exc: Exception, config: BackgroundConfig | None = None) -> None:
    """Log only fixed descriptions and error types, never DB contents/tracebacks."""
    code = getattr(exc, "winerror", None) or getattr(exc, "errno", None)
    if isinstance(exc, FileNotFoundError):
        message = "DB 파일을 찾을 수 없습니다. C:\\root\\cosmohacks\\test.db 위치를 확인하세요."
    elif isinstance(exc, sqlite3.Error):
        message = "SQLite DB를 읽을 수 없습니다. 파일 손상·읽기 권한·잠금 상태를 확인하세요."
    elif isinstance(exc, ViewerError):
        message = "DB 구조 또는 실행 옵션이 올바르지 않습니다. keylogger.id/content와 IP·포트를 확인하세요."
    elif code in {errno.EADDRINUSE, 10048}:
        message = "서버 포트를 이미 사용 중입니다. 기존 실행 또는 같은 포트를 사용하는 프로그램을 확인하세요."
    elif code in {errno.EADDRNOTAVAIL, 10049}:
        message = "서버 IP가 이 PC에 할당되어 있지 않습니다. 기본 실행 옵션을 사용하세요."
    elif code in {errno.EACCES, errno.EPERM, 10013}:
        message = "서버 실행 권한이 없습니다. DB 읽기 권한과 포트 사용 권한을 확인하세요."
    else:
        message = "서버를 시작하거나 유지할 수 없습니다. DB와 실행 환경을 확인하세요."
    logger.error("%s [오류 유형: %s]", message, type(exc).__name__)


def _validate_config(config: BackgroundConfig) -> BackgroundConfig:
    if not isinstance(config.database, (str, Path)) or not str(config.database).strip():
        raise ViewerError("DB 경로가 필요합니다.")
    if not isinstance(config.port, int) or isinstance(config.port, bool) or not 0 <= config.port <= 65535:
        raise ViewerError("포트가 올바르지 않습니다.")
    return BackgroundConfig(Path(config.database).expanduser().resolve(), ipv4_host(config.host), config.port)


class _Arguments(argparse.ArgumentParser):
    def error(self, message):
        # argparse's message can contain arbitrary command-line values.
        raise ViewerError("실행 옵션이 올바르지 않습니다.")


def parse_args(argv: list[str] | None = None) -> BackgroundConfig:
    parser = _Arguments(add_help=False)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB)
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args(argv)
    return _validate_config(BackgroundConfig(args.db, args.host, args.port))


def run(config: BackgroundConfig, *, log_path: Path | None = None,
        server_factory=None, mutex_factory=None) -> int:
    """Block while serving. Initialization/serve errors return 1; duplicates 0."""
    try:
        logger = _logger(Path(log_path) if log_path is not None else default_log_path())
    except (OSError, ValueError):
        # There is no alternate console or dialog when the log cannot be opened.
        return 1
    server = None
    mutex = None
    result = 1
    try:
        config = _validate_config(config)
        mutex = (mutex_factory or WindowsSessionMutex)()
        if mutex.acquire():
            if not config.database.is_file():
                raise FileNotFoundError()
            source = SQLiteContentSource(config.database, label=f"{config.database.name} / keylogger")
            server = (server_factory or create_server)(source, port=config.port, mode="sqlite", host=config.host)
            logger.info("서버 실행 중 · IP %s · 포트 %s · DB 읽기 전용", config.host, server.server_address[1])
            server.serve_forever(poll_interval=0.25)
            logger.info("서버 실행이 종료되었습니다.")
        # An already-running instance exits silently, with no additional message.
        result = 0
    except KeyboardInterrupt:
        result = 0
    except Exception as exc:
        _log_error(logger, exc, config)
    finally:
        if server is not None:
            try:
                server.server_close()
            except Exception as exc:
                _log_error(logger, exc, config)
                result = 1
        if mutex is not None:
            try:
                mutex.close()
            except Exception as exc:
                _log_error(logger, exc, config)
                result = 1
        if not _close_logger(logger):
            result = 1
    return result


def record_startup_failure() -> None:
    """Last-resort entry-point logging without propagating any file errors."""
    logger = None
    try:
        logger = _logger(default_log_path())
        logger.error("프로그램 초기화 또는 종료 중 오류가 발생하여 실행하지 못했습니다.")
    except Exception:
        pass
    finally:
        if logger is not None:
            _close_logger(logger)


def main(argv: list[str] | None = None, **run_options) -> int:
    try:
        config = parse_args(argv)
    except Exception as exc:
        try:
            path = run_options.get("log_path")
            logger = _logger(Path(path) if path is not None else default_log_path())
        except (OSError, ValueError):
            return 1
        try:
            _log_error(logger, exc)
        finally:
            _close_logger(logger)
        return 1
    return run(config, **run_options)


if __name__ == "__main__":
    raise SystemExit(main())
