# Windows Keylogger

프로젝트에서 실제 사용한 `keylogger.exe`와 대응하는 Python 소스를 보관합니다. 실행 파일은 재빌드하지 않고 원본 그대로 포함했습니다.

이 프로그램은 실행 중인 Windows 환경의 **전역 키보드 입력**을 기록합니다. 체험 앱의 특정 입력창만 대상으로 하지 않습니다. 프로젝트의 실습용 Windows PC/VM에서 예시 입력으로 사용합니다.

## 파일

| 파일 | 용도 |
| --- | --- |
| `keylogger.exe` | 실제 사용한 Windows 실행 파일 |
| `keylogger.py` | 함께 제공된 검토·수정용 소스 |

실행 파일의 SHA-256:

```text
b6e7bb2d78f40388a9fb1abd3d3c5d01dd6eae3dcf4129f0fc42277447e7a47b
```

PowerShell에서 `Get-FileHash .\keylogger.exe -Algorithm SHA256`으로 확인할 수 있습니다. 이 값은 파일의 동일성을 확인하기 위한 것입니다.

제공 EXE는 Python 3.14와 pynput 1.8.2를 포함합니다. EXE를 실행하지 않고 내부 `keylogger` 코드 객체를 소스의 컴파일 결과와 대조했으며, 빌드 경로를 제외하고 일치합니다.

## 실행과 종료

1. 실습용 Windows PC/VM으로 `keylogger.exe`를 복사해 실행합니다.
2. 콘솔 창에서 기록 시작, 사용자 ID, DB 경로를 확인합니다.
3. 예시 문자열을 입력하면 약 1초마다 해당 사용자의 `content` 뒤에 추가됩니다.
4. 종료할 때는 프로그램 콘솔에서 **Ctrl+C**를 누릅니다.

Python을 따로 설치할 필요는 없습니다. 실행 계정에는 아래 경로의 생성·쓰기 권한이 필요합니다.

## 저장 데이터

- DB: `C:\root\cosmohacks\test.db`
- 테이블: `keylogger`
- `id`: 실행한 Windows 사용자명
- `content`: 누적 입력 문자열

저장하는 것은 키 이벤트를 이어 붙인 기록입니다. 예를 들어 Backspace는 기존 문자를 지우지 않고 `[BACKSPACE]`로 남으므로, 입력창에 최종 표시된 텍스트와는 다를 수 있습니다.

```sql
CREATE TABLE IF NOT EXISTS keylogger (
    id TEXT PRIMARY KEY NOT NULL,
    content TEXT NOT NULL DEFAULT ''
);
```

폴더·DB·테이블이 없으면 생성하며, 기존 데이터는 유지합니다. 기존 테이블은 `id`, `content` 열과 `id`의 PRIMARY KEY 또는 UNIQUE 조건이 필요합니다. 구조가 다른 테이블을 자동으로 변경하지는 않습니다.

이 파일에는 게임의 단계 전환, 체험 종료 후 기록 초기화, 백엔드 연동이 포함되어 있지 않습니다. DB와 개인 입력 내용은 저장소에 포함하지 않습니다.

## 소스에서 실행·빌드

Windows에서 이 폴더로 이동한 뒤 실행합니다.

```powershell
py -m pip install pynput==1.8.2 pyinstaller
py keylogger.py
```

EXE를 새로 빌드하려면 다음 명령을 사용합니다.

```powershell
py -m PyInstaller --clean --onefile --console --collect-submodules pynput keylogger.py
```

결과는 `dist/keylogger.exe`입니다. 위 명령은 다시 빌드하는 방법이며, 빌드 환경과 의존성 버전에 따라 제공 EXE와 바이트가 달라질 수 있습니다.

## 확인 범위

- 제공자는 이 EXE의 실제 사용 검증을 완료했다고 확인했습니다.
- 저장소 정리 과정에서 원본 EXE·소스와 복사본의 SHA-256 일치 및 소스 문법을 확인했습니다.
- 정리 작업 중에는 EXE나 전역 키보드 리스너를 실행하지 않습니다.

라이브러리: [pynput](https://github.com/moses-palmer/pynput), [PyInstaller](https://github.com/pyinstaller/pyinstaller). 각 라이브러리의 라이선스와 배포 조건은 해당 프로젝트를 따릅니다.
