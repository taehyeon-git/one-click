# Backend

주 담당: @taehyeon-git. 보조: @harold820 (VM 에이전트·연동), @iamgyun (상태 전이·결과 API).

Python 3.14 + FastAPI + SQLite + SQLAlchemy + Alembic을 사용합니다. 의존성은 **uv 0.14.0과 `uv.lock`**으로 관리합니다. #1의 실행 기반 위에 #5의 익명 쿠키 인증·CSRF·Origin 검증, 단일 VM 사용권 배정과 화면 인증을 구현합니다. 실제 VM 준비·활성화, 화면 중계, 종료·자동 복원은 후속 이슈에서 연결합니다.

#5의 선행 이슈는 [PR #18](https://github.com/taehyeon-git/one-click/pull/18)에서 구현한 #1입니다. 실제 VM 준비와 연결 수명은 #6·#7에서 이어집니다.

## 로컬 실행

Python 3.14와 uv 0.14.0을 준비합니다. uv가 없으면 `python -m pip install uv==0.14.0`으로 설치할 수 있습니다. [공식 설치 안내](https://docs.astral.sh/uv/getting-started/installation/)도 참고하세요.

저장소 루트에서 아래 명령을 실행합니다. 가상 환경은 uv가 `backend/.venv`에 생성하며 별도 활성화가 필요하지 않습니다.

```powershell
cd backend
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
uv sync --locked --dev
uv run --locked alembic upgrade head
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

위는 PowerShell 명령입니다. macOS/Linux에서는 `backend/`에서 `.env`가 없을 때 `cp .env.example .env`로 복사하고 같은 uv 명령을 사용합니다. 기존 `.env`가 있으면 덮어쓰지 말고 새 항목을 반영합니다. 루트의 `.env.example`은 설계 참고용이므로 복사하지 않습니다.

코드의 `COOKIE_SECURE` 기본값은 `true`입니다. 예제 `.env`는 HTTP 루프백에서 쿠키를 보낼 수 있도록 **개발 전용 `COOKIE_SECURE=false`**를 명시합니다. 운영에서는 HTTPS Origin과 `COOKIE_SECURE=true`를 사용해야 합니다. `.env` 없이 HTTP로 실행하면 상태 API는 사용할 수 있지만 Secure 쿠키를 사용하는 세션 흐름은 정상 복구되지 않을 수 있습니다.

- API 프로세스 확인: <http://127.0.0.1:8000/api/health>
- DB 준비 확인: <http://127.0.0.1:8000/api/ready>
- Swagger UI: <http://127.0.0.1:8000/docs>

개발 서버는 로컬 PC에서 확인하는 용도입니다. 휴대폰 QR 접속, HTTPS, 프론트엔드와 VM 화면 연결은 아직 제공하지 않습니다.

## VM 없이 참가자 세션 확인

위 서버를 실행한 상태에서 다른 PowerShell 창에서 확인합니다. 쿠키는 `WebRequestSession`에 보관하고 원문을 출력하지 않습니다.

```powershell
$base = 'http://127.0.0.1:8000'
$bootstrap = Invoke-RestMethod -Method Post -Uri "$base/api/browser-session" `
    -Headers @{ Origin = $base } -SessionVariable participant
$current = Invoke-RestMethod -Uri "$base/api/session/current" -WebSession $participant
$current | ConvertTo-Json -Depth 5
$availability = Invoke-RestMethod -Uri "$base/api/availability"
$availability | ConvertTo-Json
$restored = Invoke-RestMethod -Method Post -Uri "$base/api/browser-session" `
    -Headers @{ Origin = $base } -WebSession $participant
$restored.csrf_token -eq $bootstrap.csrf_token
```

새 DB에서는 현재 체험이 `null`, VM은 `RESETTING`, 사용 가능 여부는 `false`입니다. 마지막 값은 같은 참가자의 CSRF 토큰을 복구했으므로 `True`입니다. 다른 `WebRequestSession`으로 bootstrap하면 새 참가자가 됩니다. 시작 요청은 `Origin`, `X-CSRF-Token`, `Idempotency-Key`와 `{"scenario":"incident-response"}`가 필요하지만 초기 VM은 409 `VM_NOT_READY`로 거부합니다.

테스트는 격리된 DB에서 VM 준비·활성화를 구성해 배정과 화면 인증을 검증합니다. 공개 상태 변경 API나 VM이 준비됐다고 가정하는 자동 전환은 없습니다. 실제 운영 상태 전환은 #6·#7에서 호스트 준비 확인과 연결 정리를 연결해야 합니다.

## 설정

우선순위는 실행 환경변수 → `backend/.env` → 기본값입니다. `.env`와 상대 DB 경로는 실행 위치와 관계없이 `backend/`를 기준으로 해석합니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `APP_ENV` | `development` | `development`, `test`, `production`. production은 HTTPS Origin과 Secure 쿠키 설정을 검사하지만 TLS 서버를 직접 구성하지 않음 |
| `DATABASE_PATH` | `./var/oneclick.sqlite3` | SQLite 파일 경로. 절대 경로도 허용, `:memory:`는 사용하지 않음 |
| `API_DOCS_ENABLED` | `true` | `false`이면 `/docs`, `/openapi.json` 비활성화 |
| `PUBLIC_ORIGIN` | `http://127.0.0.1:8000` | 브라우저의 표준 HTTP(S) Origin. 소문자 호스트, 기본 포트 생략, 경로·마지막 `/` 없이 지정 |
| `COOKIE_SECURE` | `true` | `false`는 development/test의 루프백 Origin에서만 허용. 예제 `.env`의 false는 로컬 전용 |
| `BROWSER_SESSION_TTL_SECONDS` | `86400` | 참가자 수명, 60~604800초. 재요청으로 연장하지 않음 |
| `PREPARATION_TIMEOUT_SECONDS` | `60` | 새 사용권의 준비 기한, 1~600초 |
| `INTERNAL_AUTH_TOKEN` | 빈 값 | 신뢰 프록시 전용 비밀값, 공백·제어 문자 없는 최소 32자 표시 가능한 ASCII. 빈 값이면 내부 화면 인증을 항상 거부 |
| `VNC_PASSWORD` | 빈 값 | 선택적인 체험용 VNC 암호. 현재 ACTIVE 소유자의 화면 접속 응답에만 포함 |

잘못된 설정은 시작 시 오류로 처리합니다. `.env`의 알 수 없는 항목도 오류이므로 새 설정을 추가할 때는 `app/config.py`와 `.env.example`을 함께 수정합니다. 운영용 설정과 배포는 #15에서 추가합니다.

## DB와 마이그레이션

`alembic upgrade head`가 DB 디렉터리와 파일, `alembic_version`, `vm_slots`, `browser_sessions`, `experiences`, `start_keys`를 생성합니다. 기존 #1 DB에서도 이 명령으로 `0002_sessions`를 적용합니다. API 시작 시 자동 마이그레이션이나 `create_all()`은 실행하지 않습니다.

- `vm_slots`는 `id = 1` 제약과 기본키로 **최대 한 행**만 허용합니다.
- 최초 행은 `vm_id = demo-01`, `state = RESETTING`입니다. 실제 VM 준비를 확인하기 전에는 배정 가능한 `READY`로 간주하지 않습니다.
- 이미 적용한 마이그레이션을 다시 실행해도 현재 상태를 덮어쓰지 않습니다.
- 배정 트랜잭션의 첫 쓰기에서 SQLite 쓰기 잠금을 얻고, 현재 포인터가 없는 `READY` VM만 `PREPARING` 체험에 배정합니다. 다른 프로세스의 요청도 같은 DB 잠금으로 직렬화됩니다.
- 같은 참가자의 유효한 사용권은 재사용합니다. 과거 키·만료된 사용권은 재사용하지 않으며 자동으로 VM을 반환하지 않습니다.
- `/api/ready`는 DB 연결, 마이그레이션 버전, 기본 행을 확인합니다. **VM 연결·초기화 완료를 뜻하지 않습니다.**
- DB 미생성, 버전 불일치, 기본 행 누락, 읽기 실패 시 `/api/ready`는 503을 반환하고 `/api/health`는 계속 200을 반환합니다.

모델 변경 시 마이그레이션을 만들고 생성된 코드를 리뷰합니다. `downgrade`는 데이터를 삭제할 수 있으므로 개발용 임시 DB에서만 검증합니다.

```bash
uv run --locked alembic revision --autogenerate -m "describe schema change"
uv run --locked alembic upgrade head
uv run --locked alembic check
```

## 코드 구조

```text
backend/
├── app/
│   ├── main.py          # Uvicorn 진입점 (app.main:app)
│   ├── application.py   # 앱 팩터리, lifespan, 라우터 등록
│   ├── config.py        # 설정 검증과 경로 해석
│   ├── database.py      # SQLite 엔진, DB 준비 검사
│   ├── models.py        # SQLAlchemy 모델
│   ├── schemas.py       # 응답 모델
│   ├── errors.py        # 공통 오류 응답
│   ├── security.py      # 쿠키, CSRF, Origin, 화면 소유권 검증
│   ├── session_service.py # 트랜잭션과 사용권 배정
│   └── api/             # health.py, sessions.py, desktop.py
├── migrations/         # Alembic 버전 관리
├── tests/              # 설정, API, DB 제약과 마이그레이션 검증
├── alembic.ini
├── .env.example
├── .python-version
├── pyproject.toml
└── uv.lock
```

후속 기능은 `app/api/`에 라우터를 추가하고 `application.py`에서 등록합니다. 오류는 `ApiError`와 공통 응답 형식을 사용하며, API 변경을 [API 계약](../docs/api.md)에 반영합니다.

내부 화면 인증은 Nginx의 `internal` 인증 하위 요청으로만 연결합니다. 프록시는 원본 `Cookie`·`Origin`을 전달하고 `X-Original-URI`를 실제 화면 요청 URI로, `X-Internal-Auth`를 서버 전용 비밀값으로 덮어씁니다. 백엔드 포트는 신뢰 프록시의 사설 접근만 허용해야 합니다. 이 PR은 Nginx 설정이나 WebSocket 중계를 배포하지 않습니다. 모든 응답은 `no-store`이며 토큰·쿠키·VNC 암호 및 예외 상세를 로그에 남기지 않습니다.

## 검증

`backend/`에서 실행합니다. pytest는 임시 디렉터리의 DB만 사용합니다.

```bash
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked pytest -q
uv run --locked alembic upgrade head
uv run --locked alembic check
```

GitHub Actions도 Windows와 Ubuntu에서 잠금 파일 설치, 위 검사와 마이그레이션을 실행합니다. 패키지 변경 시 `uv add` 또는 `uv lock`으로 `pyproject.toml`과 `uv.lock`을 함께 갱신합니다.

## 다음 구현 범위

| 이슈 | 추가할 기능 |
| --- | --- |
| #6 | VMware 호스트 에이전트, 초기화 작업과 실제 준비 확인 |
| #7 | ACTIVE 전환·만료 시각, 종료·초기화 상태 전이, 기존 WebSocket 종료와 중복 연결 정리 |
| #9 | 통합 게임 단계·선택 이벤트 계약 |
| #13 | 결과 저장과 조회 |

브라우저별 참가자 세션은 여러 개여도 VM 사용권은 한 번에 하나입니다. 현재 조회에는 아직 정리되지 않은 만료 상태가 남을 수 있지만, 화면 인증은 서버 시각으로 만료를 확인해 거부합니다. 연결 시점의 인증만으로 이미 열린 WebSocket이 종료되지는 않으므로 #7의 연결 정리 후에만 다음 참가자에게 배정해야 합니다.
