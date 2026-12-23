# API 계약과 구현 상태

현재 구현은 #1의 실행 기반 위에 #5의 익명 인증, 단일 VM 사용권 배정, 화면 접속 검증을 추가합니다. #5의 선행 작업은 [PR #18](https://github.com/taehyeon-git/one-click/pull/18)에서 구현한 #1입니다.

**아직 연결하지 않은 기능:** 실제 VM 준비 확인과 `ACTIVE` 전환, 종료·자동 초기화·기존 WebSocket 종료(#6·#7), 화면 중계 배포(#4·#15), 결과 저장(#13). 새 DB의 VM은 `RESETTING`이므로 시작 요청은 409입니다. 신뢰할 수 있는 호스트·수명 관리 코드가 준비를 확인한 뒤에만 `READY`로 전환해야 합니다. 공개 상태 변경 API나 자동으로 준비 완료를 가정하는 코드는 없습니다.

## 구현된 경로

| 메서드 | 경로 | 인증/요청 | 응답 |
| --- | --- | --- | --- |
| GET | `/api/health` | 없음 | 200 `{"status":"ok"}` |
| GET | `/api/ready` | 없음 | DB 준비 시 200 `{"status":"ok","database":"ready"}`, 그 외 503 |
| POST | `/api/browser-session` | 허용된 Origin | 200: 참가자 쿠키 생성/복구, CSRF 토큰과 만료 시각 |
| GET | `/api/availability` | 없음 | 200: VM 상태와 `available`, 참가자 정보 제외 |
| POST | `/api/session/start` | 쿠키 + Origin + CSRF + Idempotency-Key | 202: 새 사용권, 200: 기존 사용권, 409: 배정 불가 |
| GET | `/api/session/current` | 쿠키 | 200: 본인 현재 사용권 또는 `session: null` |
| POST | `/api/session/desktop-access` | 쿠키 + Origin + CSRF + 본문 `lease_id` | 200: 화면 주소, 409: 본인 준비 중, 403: 접근 불가 |
| GET | `/internal/desktop-auth` | 신뢰 프록시 전용 헤더와 원본 쿠키·Origin | 204: 연결 허용, 401/403: 거부 |

`/docs`와 `/openapi.json`에는 공개 API만 표시합니다. 내부 화면 인증은 OpenAPI에서 제외합니다. `/api/ready`는 DB 연결, 마이그레이션 버전과 VM 기본 행을 검사하며, VM이 체험 가능한지는 `/api/availability`로 확인합니다.

Swagger에서는 먼저 `/api/browser-session`을 실행한 뒤 반환된 CSRF 토큰을 `X-CSRF-Token` 입력에 넣습니다. 시작 요청에는 `Idempotency-Key`도 지정합니다. Origin과 HttpOnly 쿠키는 브라우저가 자동으로 전송하며 수동 입력하지 않습니다. OpenAPI는 쿠키 인증 방식과 필수 헤더, 오류 응답을 포함합니다.

## 공통 규칙

- 공개 배포는 웹 페이지, `/api/*`, `/ws/*`가 같은 HTTPS Origin을 사용합니다. 별도 Origin의 개발 프론트엔드는 API 프록시를 구성합니다. CORS 허용 목록은 이번 구현에 없습니다.
- `PUBLIC_ORIGIN`은 브라우저가 보내는 표준 Origin 형식이어야 합니다. 호스트는 소문자로 쓰고 기본 포트(`https`의 443, `http`의 80), 경로, 마지막 `/`, 쿼리·fragment를 생략합니다. 형식이 다른 설정은 시작 시 거부합니다. 요청의 `Origin`은 설정값과 정확히 일치해야 하며, 누락·중복도 거부합니다.
- 익명 쿠키 이름은 `oneclick_session`이며 `HttpOnly; Secure; SameSite=Lax; Path=/`를 사용합니다. HTTP 루프백 개발에서만 `COOKIE_SECURE=false`를 설정할 수 있습니다.
- 인증 쿠키 원문은 DB에 저장하지 않고 SHA-256 해시로 조회합니다. 참가자 ID와 사용권 ID는 인증 토큰이 아닙니다.
- `POST /api/browser-session`은 CSRF 발급 전 경로이므로 Origin을 검사합니다. 시작과 화면 접속 정보 요청은 `X-CSRF-Token`도 검사합니다.
- 모든 응답에 `Cache-Control: no-store`를 적용합니다. 쿠키, CSRF 토큰, 내부 토큰, VNC 암호를 로그에 기록하지 않습니다. 오류 응답은 제출한 값이나 SQL·예외 상세를 포함하지 않으며, HTTP 미들웨어도 예상치 못한 예외의 상세가 Uvicorn 로그에 전달되지 않도록 처리합니다.
- 시각은 서버 기준 UTC ISO 8601 문자열입니다. 새로고침이나 재요청으로 참가자/사용권 만료 시각을 연장하지 않습니다.

## 브라우저 세션

QR에는 공통 웹 주소만 넣습니다. 웹 진입 시 `/api/browser-session`을 호출합니다.

```json
{
  "csrf_token": "<현재 참가자의 CSRF 토큰>",
  "expires_at": "2027-01-01T09:00:00Z"
}
```

유효한 쿠키가 있으면 같은 참가자와 CSRF 토큰을 반환합니다. 쿠키가 없거나 무효·만료이면 새 참가자 세션과 쿠키를 생성합니다. 기본 참가자 수명은 86,400초이며 기존 세션 복구 시 갱신하지 않습니다. bootstrap 이외의 인증 필요 API는 무효 쿠키에 401 `AUTH_REQUIRED`를 반환합니다.

같은 브라우저의 새로고침은 유효한 쿠키로 참가자 세션을 복구합니다. 다른 휴대폰·브라우저·시크릿 창은 별도 쿠키 저장소이므로 새 참가자 세션을 가집니다. 참가자가 늘어도 VM은 한 대이며, QR 접속만으로 VM 사용권을 배정하지 않습니다.

## 식별자

| 식별자 | 형식 | 의미 |
| --- | --- | --- |
| `browser_session_id` | UUID v4 | DB 내부 참가자 식별자. bootstrap 응답에 노출하지 않음 |
| `session_id` | UUID v4 | 한 번의 통합 미션 체험. 브리핑부터 결과까지 같은 ID |
| `lease_id` | UUID v4 | 해당 체험의 VM 사용권. 과거 연결과 현재 배정을 구분 |
| `vm_id` | `demo-01` | 고정된 단일 VM |
| `scenario` | `incident-response` | 입력 유출 → 파일 잠금 → 대응·복구 통합 미션 |
| `stage_id` | 시나리오별 문자열, 예정 | 단계가 바뀌어도 세션/사용권 유지. 구체적인 단계·이벤트는 #9에서 확정 |

## 시작과 현재 사용권

시작 요청에는 다음 본문과 `Idempotency-Key`를 보냅니다. 키는 **1~128자**, 정규식 `[A-Za-z0-9._:-]{1,128}`을 만족하는 단일 헤더여야 합니다. UUID 문자열을 사용할 수 있습니다.

```json
{"scenario": "incident-response"}
```

배정은 SQLite 트랜잭션의 첫 쓰기에서 단일 VM 행의 잠금을 얻은 후 판단합니다. 프로세스 메모리의 플래그를 사용하지 않습니다. `READY`이고 현재 체험 포인터가 비어 있을 때만 새 체험과 사용권을 만들며 VM·체험 상태는 `PREPARING`이 됩니다.

- 다른 참가자가 점유 중이면 409 `VM_BUSY`입니다. `RESETTING`·`ERROR` 등 준비되지 않은 상태에서는 409 `VM_NOT_READY`입니다.
- 같은 참가자의 현재 유효한 사용권이 있으면 새 키를 사용해도 기존 사용권을 200으로 반환합니다.
- 같은 참가자의 같은 키·같은 본문 재요청은 **현재 유효한 같은 사용권**을 200으로 반환합니다. 응답의 서버 시각·현재 상태는 갱신될 수 있습니다.
- 같은 키에 다른 본문은 409 `IDEMPOTENCY_CONFLICT`입니다. 이전 키가 가리키는 사용권이 만료됐거나 현재 배정이 아니면 409 `STALE_REQUEST`이며 새 체험을 만들지 않습니다.
- 새 키로 만료된 본인 사용권을 재사용하려 해도 409 `SESSION_EXPIRED`입니다. 만료만으로 VM을 자동 반환하거나 다음 참가자에게 배정하지 않습니다.
- 키는 참가자별로 구분합니다. 서로 다른 참가자가 같은 문자열을 사용해도 요청을 공유하지 않습니다.

새 사용권 응답 예시:

```json
{
  "session": {
    "session_id": "9b33e0ea-9a27-4e46-b287-02706c31f705",
    "lease_id": "a5b69c21-7ed1-4e5e-bc2f-49092f00efce",
    "status": "PREPARING",
    "scenario": "incident-response",
    "expires_at": null
  },
  "server_time": "2027-01-01T09:00:00Z"
}
```

준비 기한은 배정 시 `PREPARATION_TIMEOUT_SECONDS`(기본 60초)로 기록합니다. `PREPARING`에서는 화면 접근을 허용하지 않습니다. `ACTIVE` 전환과 체험 만료 시각 설정은 #6·#7의 신뢰 수명 관리 코드에서 수행해야 합니다.

`GET /api/session/current`는 본인이 소유한 현재 VM 포인터의 체험을 반환하며, 없거나 다른 참가자가 사용 중이면 `session: null`입니다. 인증 쿠키가 없으면 null 대신 401입니다. 아직 수명 관리 작업이 연결되지 않았으므로 만료된 체험도 저장된 `ACTIVE` 또는 `PREPARING` 상태로 조회될 수 있습니다. **상태 조회는 화면 접근 허가가 아닙니다.** 화면 인증과 시작 재요청은 서버 시각으로 만료를 별도 검사하고 거부합니다.

## 화면 접속 정보

`POST /api/session/desktop-access`에 현재 체험의 `lease_id`를 보냅니다.

```json
{"lease_id": "a5b69c21-7ed1-4e5e-bc2f-49092f00efce"}
```

참가자 인증, CSRF, Origin에 더해 현재 포인터, 소유자, VM과 체험의 `ACTIVE` 상태, 만료 전을 모두 검사합니다. 본인 현재 사용권이 유효한 `PREPARING`이면 409 `DESKTOP_NOT_READY`, 다른 사용자·과거 사용권·만료·기타 비활성 상태는 403 `DESKTOP_FORBIDDEN`입니다.

```json
{
  "websocket_url": "wss://play.example.com/ws/desktop?lease_id=a5b69c21-7ed1-4e5e-bc2f-49092f00efce",
  "vnc_credentials": {"password": "<설정된 체험용 VNC 암호>"}
}
```

주소는 `PUBLIC_ORIGIN`에서 만들며 쿠키·암호·내부 토큰을 URL에 넣지 않습니다. `VNC_PASSWORD`가 비어 있으면 `vnc_credentials` 필드를 생략합니다. 설정돼 있으면 현재 ACTIVE 소유자에게만 반환합니다. 이 API는 실제 WebSocket/VNC 연결을 생성하거나 중계 서비스를 배포하지 않습니다.

## 내부 화면 인증: Nginx → 백엔드

`GET /internal/desktop-auth`는 신뢰 프록시의 인증 하위 요청 전용입니다.

| 헤더 | 전달할 값 |
| --- | --- |
| `X-Internal-Auth` | 서버에만 보관한 `INTERNAL_AUTH_TOKEN`과 같은 값 |
| `Origin` | 원래 브라우저 WebSocket 요청의 Origin |
| `Cookie` | 원래 브라우저 요청의 참가자 쿠키 |
| `X-Original-URI` | `/ws/desktop?lease_id=<UUID>` 형태의 원래 요청 URI |

`INTERNAL_AUTH_TOKEN`이 비어 있으면 항상 403으로 거부합니다. 설정할 때는 공백·제어 문자 없는 최소 32자의 표시 가능한 ASCII로 이루어진 충분히 무작위인 값을 사용하고 프록시와 백엔드에만 보관합니다. 원본 URI는 256자 이내이며 정확한 경로와 단일 `lease_id` 쿼리만 허용합니다.

- `204`: 신뢰 프록시, Origin, 참가자 인증, 현재 ACTIVE 사용권 소유권과 만료 검사를 모두 통과.
- `401`: 브라우저 인증이 없거나 무효·만료.
- `403`: 내부 토큰·Origin·URI가 잘못되었거나, 다른 소유자·과거 사용권·준비 중·비활성·만료.

DB 조회가 잠금 때문에 지연되어도 요청 시작 시각만으로 허가하지 않습니다. 조회를 끝낸 시점에 참가자와 사용권의 만료를 다시 검사합니다.

배포 시 Nginx 인증 location을 `internal`로 두고, 외부 `/internal/*` 경로는 노출하지 않습니다. Nginx는 외부에서 받은 `X-Internal-Auth`와 `X-Original-URI`를 신뢰하지 말고 위 서버 값과 실제 요청 URI로 덮어써야 합니다. 백엔드 직접 포트도 신뢰 프록시의 사설 접근만 허용합니다. 실제 Nginx 배포 구성은 #15에서 연결합니다.

이 검사는 새 연결 시점의 허가입니다. 이미 연결된 WebSocket의 종료·중복 탭 정리·VM 초기화 완료 후 재배정은 #7에서 구현해야 합니다.

## 공통 오류

```json
{"error": {"code": "VM_BUSY", "message": "다른 참가자가 체험 중입니다."}}
```

UI는 `message` 문구 대신 HTTP 상태와 `error.code`로 분기합니다.

| 상태 | 코드 | 의미 |
| --- | --- | --- |
| 401 | `AUTH_REQUIRED` | 참가자 쿠키가 없거나 무효·만료 |
| 403 | `ORIGIN_FORBIDDEN`, `CSRF_INVALID` | 요청 출처 또는 CSRF 검증 실패 |
| 403 | `DESKTOP_FORBIDDEN` | 화면 접근 조건 또는 신뢰 프록시 검증 실패 |
| 404 / 405 | `NOT_FOUND` / `METHOD_NOT_ALLOWED` | 경로/메서드 없음. 405는 Allow 헤더 유지 |
| 409 | `VM_BUSY`, `VM_NOT_READY`, `DESKTOP_NOT_READY` | 점유 중 또는 VM/화면 준비 미완료 |
| 409 | `IDEMPOTENCY_CONFLICT`, `STALE_REQUEST`, `SESSION_EXPIRED` | 시작 요청 재사용 불가 |
| 422 | `VALIDATION_ERROR`, `INVALID_SCENARIO`, `IDEMPOTENCY_KEY_REQUIRED` | 본문·시나리오·시작 키 형식 오류 |
| 500 | `INTERNAL_ERROR` | 상세를 숨긴 서버 오류 |
| 503 | `DATABASE_NOT_READY`, `DATABASE_UNAVAILABLE` | DB 준비 실패 또는 잠금 등 일시 사용 불가 |

## 후속 API — 미구현

| 메서드 | 경로 | 예정 역할 |
| --- | --- | --- |
| POST | `/api/session/end` | 현재 사용권 종료 요청, 기존 연결 정리 및 복원 시작 |
| GET | `/api/session/result` | 본인 결과 조회 |
| GET | 에이전트 `/internal/health` | 지정 VM의 관측 상태 |
| POST | 에이전트 `/internal/vm/reset` | 고정 VM 초기화 작업 생성 |
| GET | 에이전트 `/internal/operations/{operation_id}` | 초기화 작업 상태 조회 |

종료 요청은 현재 `lease_id`와 요청 키를 검증해 과거 요청이 새 체험을 종료하지 않도록 구현합니다. 에이전트 API는 사설 인터페이스에서 서버 전용 인증을 사용하며 브라우저에 공개하지 않습니다. VM 경로·스냅샷·명령문은 고정 서버 설정을 사용하고, 준비 확인이 끝난 경우에만 복원 성공으로 처리합니다. 결과 문항·점수, 연결 정리, 기록 보관 기간은 후속 이슈에서 확정합니다.
