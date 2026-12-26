"""Build the standalone background Windows executable with all viewer assets."""

from pathlib import Path
import shutil
import struct
import subprocess
import sys
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
DESTINATION = ROOT / "outputs" / "ucc_viewer_windows"
WORK = ROOT / "build" / "ucc_viewer_windows"


def verify_gui_executable(path: Path) -> None:
    """Reject a console-subsystem or non-x64 build before delivering it."""
    with path.open("rb") as executable:
        if executable.read(2) != b"MZ":
            raise RuntimeError("Missing executable header")
        executable.seek(0x3C)
        pe_offset = struct.unpack("<I", executable.read(4))[0]
        executable.seek(pe_offset)
        if executable.read(4) != b"PE\0\0":
            raise RuntimeError("Missing PE header")
        machine = struct.unpack("<H", executable.read(2))[0]
        executable.seek(pe_offset + 24 + 68)
        subsystem = struct.unpack("<H", executable.read(2))[0]
    if machine != 0x8664 or subsystem != 2:
        raise RuntimeError(f"Expected x64 Windows GUI executable, got {machine=:#x}, {subsystem=}")


def verify_background_bundle(path: Path) -> None:
    from PyInstaller.archive.readers import CArchiveReader

    bundle = CArchiveReader(str(path))
    module_archive = next(name for name in bundle.toc if name.endswith('.pyz'))
    modules = bundle.open_embedded_archive(module_archive).toc
    if 'ucc_viewer.background' not in modules:
        raise RuntimeError('Background server entry point is missing')
    if any(name == 'ucc_viewer.launcher' or name == 'webbrowser'
           or name == 'tkinter' or name.startswith('tkinter.') for name in modules):
        raise RuntimeError('Background package must not include the GUI launcher or browser opener')
    names = {name.replace('\\', '/'): name for name in bundle.toc}
    for asset in ['index.html', 'app.css', 'app.js', 'replay-keys.js', 'skull-emblem.png']:
        name = f'ucc_viewer/static/{asset}'
        if bundle.extract(names[name]) != (ROOT / name).read_bytes():
            raise RuntimeError(f'Bundled asset is stale: {asset}')


def main() -> None:
    if sys.platform != "win32" or struct.calcsize("P") != 8:
        raise SystemExit("Build with 64-bit Python on Windows.")
    DESTINATION.mkdir(parents=True, exist_ok=True)
    WORK.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        sys.executable, "-m", "PyInstaller",
        "--noconfirm", "--onefile", "--windowed", "--noupx",
        "--name", "HackerMonitor", "--icon", "NONE",
        "--distpath", str(DESTINATION),
        "--workpath", str(WORK / "work"),
        "--specpath", str(WORK),
        "--paths", str(ROOT),
        "--add-data", f"{ROOT / 'ucc_viewer' / 'static'}:ucc_viewer/static",
        str(ROOT / "ucc_viewer" / "windows_entry.py"),
    ], cwd=ROOT, check=True)
    executable = DESTINATION / "HackerMonitor.exe"
    verify_gui_executable(executable)
    verify_background_bundle(executable)
    guide = DESTINATION / "사용방법.txt"
    shutil.copyfile(ROOT / "ucc_viewer" / "WINDOWS.md", guide)
    archive = ROOT / "outputs" / "HackerMonitor-Windows.zip"
    with ZipFile(archive, "w", ZIP_DEFLATED) as package:
        for path in (executable, guide):
            package.write(path, path.name)
    with ZipFile(archive) as package:
        if package.testzip() is not None:
            raise RuntimeError("Release archive validation failed")
    print(f"Built background Windows executable: {executable}")
    print(f"Release ZIP: {archive}")


if __name__ == "__main__":
    main()
