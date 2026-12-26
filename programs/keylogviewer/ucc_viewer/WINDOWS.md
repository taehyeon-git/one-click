# HACKER'S MONITOR — Windows 백그라운드 EXE

Windows 10/11 64비트용입니다. Python 설치나 명령어 입력 없이 실행합니다.

## 사용 순서

1. 기존 버전이 실행 중이면 먼저 종료하고, ZIP을 풀어 새 HackerMonitor.exe를 Windows VM으로 복사합니다.
2. 기존 DB 파일을 C:\root\cosmohacks\test.db 에 둡니다.
3. HackerMonitor.exe를 더블클릭합니다.
4. 화면에 창이 나타나지 않고 서버만 백그라운드에서 시작됩니다.
5. 브라우저를 직접 열어 접속합니다. VM 안에서는 http://127.0.0.1:8765, VM 밖의 같은 PC에서는 http://VM의실제IP:8765 입니다.

DB 경로와 IP를 입력하는 설정 화면은 없습니다. 실행한 PC의 네트워크 인터페이스에서 TCP 8765 포트로 접속을 받습니다. 0.0.0.0은 서버 수신 설정이며 브라우저에 입력하는 주소가 아닙니다. Windows VM의 실제 IPv4 주소를 사용하세요.

## 고정된 DB

- 파일: C:\root\cosmohacks\test.db
- 테이블: keylogger
- ID 컬럼: id
- 본문 컬럼: content

DB는 읽기 전용으로 열며, 같은 ID의 content에 추가되는 내용을 이어서 재생합니다. DB 파일이나 테이블이 없으면 오류를 로그에 남기고 종료합니다. 자동으로 데모 DB를 만들거나 실제 DB를 수정하지 않습니다.

Shift+Space, 전용 한/영 키, 두벌식 한글 조합과 백스페이스 재현을 포함합니다.

기본 시작 언어는 영어(EN)입니다. 필요하면 화면의 시작 입력 언어를 한글로 바꿀 수 있습니다. 재생 중에는 기록된 한/영 키와 Shift+Space에 맞춰 입력 모드를 전환합니다.

백스페이스는 마지막 엔터 뒤의 입력 줄에서만 삭제합니다. 현재 줄을 모두 지워도 이전 줄과 줄바꿈은 남습니다. Ctrl+Backspace나 여러 줄을 선택한 뒤 백스페이스를 눌러도 엔터 이전 기록은 보존합니다.

## 실행과 종료

상태 창, 검은 콘솔 창, 트레이 메뉴, 자동 브라우저 열기가 없습니다. 브라우저 탭을 닫아도 서버는 계속 실행됩니다.

종료하려면 실행한 Windows VM의 작업 관리자에서 HackerMonitor.exe를 종료하세요. 같은 이름의 프로세스가 여러 개 보이면 세부 정보에서 프로세스 트리를 종료하면 됩니다. 별도의 종료 프로그램은 포함하지 않습니다.

Windows를 재시작하면 서버도 종료됩니다. 다시 사용할 때 EXE를 실행하세요.

## 접속이 안 될 때

- VM 밖에서는 127.0.0.1 대신 VM의 실제 IPv4 주소로 접속합니다.
- 작업 관리자에서 HackerMonitor.exe가 실행 중인지 확인합니다.
- Windows 방화벽이 접근을 막으면 VM에서 이 프로그램의 TCP 8765 접근을 허용해야 합니다.
- 실행 오류는 %LOCALAPPDATA%\HackerMonitor\server.log 에 기록됩니다. DB 본문은 로그에 저장하지 않습니다.
- 포트 사용 중 오류가 기록되면 이전 뷰어를 종료한 뒤 다시 시도합니다.
- 다른 장소의 PC에서는 앞서 안내한 사설 VPN 등의 연결이 필요합니다. EXE 자체가 인터넷 연결을 만들어 주지는 않습니다.

## 개발자가 다시 빌드하기

저장소 루트에서 `cd programs/keylogviewer`로 이동한 뒤 64비트 Windows Python으로 실행합니다.

    python -m pip install -r ucc_viewer/requirements-build.txt
    python tools/build_ucc_windows.py

결과: outputs/ucc_viewer_windows/HackerMonitor.exe
배포 ZIP: outputs/HackerMonitor-Windows.zip

PyInstaller의 onefile/windowed 모드로 Python, SQLite와 웹 화면 파일을 묶습니다. GUI 런처와 사용자 DB는 EXE에 포함되지 않습니다.
빌드 옵션: https://pyinstaller.org/en/stable/usage.html
