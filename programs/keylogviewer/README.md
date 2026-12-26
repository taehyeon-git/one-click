# Keylog Viewer / HackerMonitor

SQLite DB에 이미 저장된 입력 기록을 브라우저에서 재생하는 체험·촬영용 뷰어입니다. 입력을 수집하는 프로그램은 포함하지 않습니다. 사용자가 실행 확인한 `HackerMonitor-Windows-v3`의 EXE와 개발용 소스를 함께 보관합니다.

외부 폴더명은 `keylogviewer`이며 Python 패키지명은 `ucc_viewer`로 유지합니다. 기존 import, 웹 자산 경로와 빌드 스크립트가 이 구조를 사용합니다.

## 포함한 파일

- `HackerMonitor.exe`: 제공된 Windows 실행 파일을 변경 없이 복사한 파일.
- `사용방법.txt`: 제공 EXE에 동봉된 사용 안내 원본.
- `ucc_viewer/`: Python 서버, Windows 진입점, 브라우저 화면과 키 동작 재생 소스. `launcher.py`와 `__main__.py`는 소스로 실행할 때 쓰며, 제공 EXE에는 포함되지 않습니다.
- `tools/build_ucc_windows.py`: Windows EXE와 배포 ZIP 생성 스크립트.
- `tests/`: SQLite 읽기·HTTP·백그라운드 실행·런처·키 재생 테스트.

제공 EXE를 실행하지 않고 내부 Python 3.11 코드 객체를 읽어 `windows_entry.py`, `__init__.py`, `background.py`, `server.py`의 컴파일 결과와 대조했으며 빌드 경로를 제외하고 모두 일치합니다. 포함된 웹 자산 5개(`index.html`, `app.css`, `app.js`, `replay-keys.js`, `skull-emblem.png`)도 소스 파일과 바이트가 같습니다. 제공본과 이 폴더의 복사본 SHA-256은 다음과 같습니다.

```text
1C3A32D0576D45A2882322539DBA20A9B1BB53D08C201B89FC81E0DEF1A02524
```

이번 파일 정리에서는 EXE를 실행하거나 다시 빌드하지 않았습니다. 아래 소스 테스트 결과와 사용자의 EXE 실행 확인은 서로 다른 검증 범위입니다. 개발 환경에 따라 재빌드한 EXE의 파일 해시는 달라질 수 있습니다.

## 제공 EXE 사용

Windows 10/11 64비트의 신뢰하는 실험 VM에서 `HackerMonitor.exe`를 실행합니다. 자세한 절차는 [사용방법.txt](사용방법.txt)를 참고하세요.

- DB 파일: `C:\root\cosmohacks\test.db`
- 테이블과 컬럼: `keylogger.id`, `keylogger.content`
- 기본 수신 주소: `0.0.0.0:8765`
- VM 내부 접속: `http://127.0.0.1:8765`
- VM 외부 접속: `http://<VM의 실제 IPv4 주소>:8765`
- 오류 로그: `%LOCALAPPDATA%\HackerMonitor\server.log`

EXE는 콘솔이나 상태 창, 브라우저를 자동으로 열지 않습니다. 브라우저 탭을 닫아도 서버는 실행 중이며, 종료는 해당 VM의 작업 관리자에서 합니다. 자동 시작 등록은 하지 않습니다.

`0.0.0.0`은 모든 IPv4 인터페이스에서 요청을 받는 설정이며 접속 주소가 아닙니다. HTTP 화면에 인증 기능이 없으므로 예시 입력만 담은 DB와 접근을 제한한 실험 VM 네트워크에서 사용합니다. 실제 비밀번호·개인정보를 넣거나 인터넷에 포트를 공개하지 않습니다. DB는 읽기 전용으로 열고, DB가 없으면 실제 DB나 데모 DB를 자동 생성하지 않습니다.

## 소스로 실행

아래 명령은 저장소 루트에서 시작합니다. Python 3.11 이상을 사용하며 뷰어 실행에는 추가 Python 패키지가 필요하지 않습니다.

```powershell
cd programs/keylogviewer
python -m ucc_viewer --demo --host 127.0.0.1 --port 8765
```

브라우저에서 `http://127.0.0.1:8765`를 열면 임시 DB의 가상 문장을 볼 수 있습니다. 터미널에서 `Ctrl+C`로 종료하면 임시 DB도 정리됩니다.

실험용 DB를 지정하려면 같은 폴더에서 실행합니다.

```powershell
python -m ucc_viewer --db "C:\실험용경로\test.db" --host 127.0.0.1 --port 8765
```

설정 파일이 필요하면 `ucc_viewer/config.example.json`을 `ucc_viewer/config.local.json`으로 복사한 뒤 `python -m ucc_viewer --config ucc_viewer/config.local.json`으로 실행합니다. 로컬 설정과 DB는 커밋하지 않습니다. 상세한 화면 조작과 키 재생의 한계는 [소스 안내](ucc_viewer/README.md)를 참고하세요.

## Windows에서 다시 빌드

64비트 Windows Python 환경에서 실행합니다. 아래 명령은 `programs/keylogviewer` 폴더 기준입니다.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r ucc_viewer/requirements-build.txt
.\.venv\Scripts\python.exe tools/build_ucc_windows.py
```

빌드 결과는 `outputs/ucc_viewer_windows/HackerMonitor.exe`, 배포 ZIP은 `outputs/HackerMonitor-Windows.zip`에 생성됩니다. 이 결과물은 Git에서 제외하며, 위의 제공 EXE를 자동으로 교체하지 않습니다. 빌드는 PyInstaller로 Python·SQLite·웹 자산을 묶고 실제 DB를 포함하지 않습니다. [Windows 안내](ucc_viewer/WINDOWS.md)도 참고하세요.

## 소스 테스트

`programs/keylogviewer`에서 실행합니다. Python 표준 라이브러리와 Node.js의 테스트 러너를 사용합니다. Node.js는 개발 테스트에만 필요합니다.

```powershell
python -m unittest discover -s tests -p "test_*.py" -v
node --test tests/test_replay_keys.cjs
```

Python 테스트 대상은 `test_ucc_viewer.py`, `test_background.py`, `test_windows_launcher.py`입니다. DB와 로그는 임시 폴더를 사용하고 실제 HTTP 테스트는 loopback 주소에서만 실행합니다. 제공 EXE나 실제 체험 DB를 실행·검증하는 명령은 아닙니다.
