"""PyInstaller --windowed entry point; do not attach or allocate a console."""

from __future__ import annotations

import os
from pathlib import Path
import sys


def main() -> int:
    # PyInstaller windowed executables set these streams to None. Libraries that
    # write diagnostics must remain safe without allocating a console window.
    try:
        for name in ("stdout", "stderr"):
            if getattr(sys, name, None) is None:
                setattr(sys, name, open(os.devnull, "w", encoding="utf-8"))
        if not getattr(sys, "frozen", False) and not __package__:
            sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
        from ucc_viewer.background import main as launch
        return launch()
    except Exception:
        # Never let the windowed bootloader display an exception dialog.
        try:
            from ucc_viewer.background import record_startup_failure
            record_startup_failure()
        except Exception:
            pass
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
