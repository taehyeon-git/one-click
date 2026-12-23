# Backend

주 담당: @taehyeon-git. 보조: @harold820 (VM 에이전트·연동), @iamgyun (상태 전이·결과 API).

Python 3.14 + FastAPI + SQLite + SQLAlchemy + Alembic을 사용합니다. 의존성은 **uv 0.14.0과 `uv.lock`**으로 관리합니다. 현재 구현은 [#1](https://github.com/taehyeon-git/one-click/issues/1)의 실행 기반, 설정, DB 마이그레이션, 상태 확인 API와 공통 오류 응답입니다. 참가자 인증, VM 배정, 화면 중계, 자동 복원은 후속 이슈에서 구현합니다.

## 로컬 실행

Python 3.14와 uv 0.14.0을 준비합니다. uv가 없으면 `python -m pip install uv==0.14.0`으로 설치할 수 있습니다. [공식 설치 안내](https://docs.astral.sh/uv/getting-started/installation/)도 참고하세요.

저장소 루트에서 아래 명령을 실행합니다. 가상 환경은 uv가 `backend/.venv`에 생성하며 별도 활성화가 필요하지 않습니다.

```bash
cd backend
uv sync --locked --dev
uv run --locked alembic upgrade head
uv run --locked uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

기본값으로 바로 실행할 수 있습니다. 설정을 바꾸려면 **`backend/.env.example`**을 같은 폴더의 `.env`로 복사한 뒤 수정합니다. 루트의 `.env.example`은 향후 서비스 연결 설계용이므로 복사하지 않습니다.

```powershell
# backend 폴더에서 선택적으로 실행 (PowerShell)
Copy-Item .env.example .env
```

macOS/Linux에서는 `cp .env.example .env`를 사용합니다. 기존 `.env`가 있으면 덮어쓰지 말고 필요한 항목만 수정합니다.

- API 프로세스 확인: <http://127.0.0.1:8000/api/health>
- DB 준비 확인: <http://127.0.0.1:8000/api/ready>
- Swagger UI: <http://127.0.0.1:8000/docs>

개발 서버는 로컬 PC에서 확인하는 용도입니다. 휴대폰 QR 접속, HTTPS, 프론트엔드와 VM 화면 연결은 아직 제공하지 않습니다.

## 설정

우선순위는 실행 환경변수 → `backend/.env` → 기본값입니다. `.env`와 상대 DB 경로는 실행 위치와 관계없이 `backend/`를 기준으로 해석합니다.

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `APP_ENV` | `development` | `development`, `test`, `production` 중 하나. 현재 환경 구분용이며 인증·HTTPS를 활성화하지 않음 |
| `DATABASE_PATH` | `./var/oneclick.sqlite3` | SQLite 파일 경로. 절대 경로도 허용, `:memory:`는 사용하지 않음 |
| `API_DOCS_ENABLED` | `true` | `false`이면 `/docs`, `/openapi.json` 비활성화 |

잘못된 설정은 시작 시 오류로 처리합니다. `.env`의 알 수 없는 항목도 오류이므로 새 설정을 추가할 때는 `app/config.py`와 `.env.example`을 함께 수정합니다. 운영용 설정과 배포는 #15에서 추가합니다.

## DB와 마이그레이션

`alembic upgrade head`가 DB 디렉터리와 파일, `alembic_version`, `vm_slots` 테이블을 생성합니다. API 시작 시 자동 마이그레이션이나 `create_all()`은 실행하지 않습니다.

- `vm_slots`는 `id = 1` 제약과 기본키로 **최대 한 행**만 허용합니다.
- 최초 행은 `vm_id = demo-01`, `state = RESETTING`입니다. 실제 VM 준비를 확인하기 전에는 배정 가능한 `READY`로 간주하지 않습니다.
- 이미 적용한 마이그레이션을 다시 실행해도 현재 상태를 덮어쓰지 않습니다.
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
│   └── api/health.py    # /api/health, /api/ready
├── migrations/         # Alembic 버전 관리
├── tests/              # 설정, API, DB 제약과 마이그레이션 검증
├── alembic.ini
├── .env.example
├── .python-version
├── pyproject.toml
└── uv.lock
```

후속 기능은 `app/api/`에 라우터를 추가하고 `application.py`에서 등록합니다. 오류는 `ApiError`와 공통 응답 형식을 사용하며, API 변경을 [API 계약](../docs/api.md)에 반영합니다.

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
| #5 | 익명 브라우저 쿠키, CSRF/Origin, 체험 세션, 단일 VM 사용권과 원자적 배정 |
| #6 | VMware 호스트 에이전트와 초기화 작업 |
| #7 | 만료, 재접속, 종료, 초기화 상태 전이 |
| #9 | 통합 게임 단계·선택 이벤트 계약 |
| #13 | 결과 저장과 조회 |

브라우저별 참가자 세션은 여러 개여도 VM 사용권은 한 번에 하나입니다. 배정은 DB 트랜잭션으로 처리하며 프로세스 메모리의 플래그에만 의존하지 않는 방향입니다. 동시 배정, 인증·소유권, 만료 테스트는 해당 기능과 함께 추가합니다.
