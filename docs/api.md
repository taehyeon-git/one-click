# API 계약 초안

상태: 구현 전. 아래 경로는 현재 동작하는 API가 아니라 팀 간 합의를 위한 계약입니다.

## 공통 규칙

- 웹 페이지, `/api/*`, `/ws/*`는 같은 HTTPS Origin을 사용합니다.
- 시간은 UTC ISO 8601 문자열로 응답합니다. 예시 시간은 실제 예약이나 일정이 아닙니다.
- 익명 브라우저 인증 쿠키는 무작위 불투명 토큰을 사용하고 `HttpOnly; Secure; SameSite=Lax; Path=/`로 설정합니다.
- 상태 변경 요청은 Origin 및 CSRF 토큰을 검증합니다. CSRF 토큰은 브라우저 세션 초기화 응답으로 전달하고 `X-CSRF-Token` 헤더로 제출합니다.
- 세션·접속권·자격 정보 응답은 `Cache-Control: no-store`로 제공합니다.
- `session_id`와 `lease_id` 자체는 인증 수단이 아닙니다. 쿠키 소유권을 함께 확인합니다.
- 오류는 아래 형식을 사용합니다.

```json
{
  "error": {
    "code": "VM_BUSY",
    "message": "다른 참가자가 체험 중입니다."
  }
}
```

## 참가자 API

| 메서드 | 경로 | 주요 응답 |
| --- | --- | --- |
| POST | `/api/browser-session` | 200: 익명 브라우저 세션과 CSRF 토큰 발급/복구 |
| GET | `/api/availability` | 200: VM 상태와 시작 가능 여부, 참가자 정보 제외 |
| POST | `/api/session/start` | 202: 준비 시작, 200: 기존 사용권, 409: 다른 참가자 사용 중 |
| GET | `/api/session/current` | 200: 현재 브라우저의 사용권 또는 `session: null` |
| POST | `/api/session/desktop-access` | 200: 인증된 화면 접속 정보, 409: 준비되지 않음 |
| POST | `/api/session/end` | 202: 종료 처리 중, 200: 이미 종료됨 |
| GET | `/api/session/result` | 200: 본인 결과, 409: 결과 준비 중 |

브라우저 세션 초기화는 유효한 쿠키가 있으면 기존 세션을 유지합니다. 이 경로는 CSRF 토큰 발급 전이므로 허용된 Origin을 검사하고 기존 세션을 임의로 교체하지 않습니다. 다른 참가자의 사용권 정보는 반환하지 않습니다.

시작/종료 요청은 `Idempotency-Key` 헤더를 사용합니다. 응답을 받지 못해 재시도할 때 같은 키를 재사용합니다. 키의 유효 범위는 인증된 브라우저 세션과 엔드포인트로 제한하고, 같은 키에 다른 요청 내용이 오면 409를 반환합니다. 같은 브라우저에서 시작 버튼을 두 번 눌러도 새 사용권을 중복 생성하지 않습니다.

시작 요청 예시:

```json
{
  "scenario": "incident-response"
}
```

통합 미션 식별자는 `incident-response`로 제안합니다. 참가자는 한 미션 안에서 입력 유출과 파일 잠금·복구를 연속 체험합니다. 알 수 없는 식별자는 거부합니다. 세부 단계 ID와 선택/결과 이벤트는 [#9](https://github.com/taehyeon-git/one-click/issues/9)에서 확정하며 VM 내부 앱 자동 실행과 진행 연동은 관측 가능한 범위를 정한 뒤 구현합니다.

현재 사용권 응답 예시:

```json
{
  "session": {
    "session_id": "session-example",
    "lease_id": "lease-example",
    "status": "ACTIVE",
    "scenario": "incident-response",
    "expires_at": "2027-01-01T09:05:00Z"
  },
  "server_time": "2027-01-01T09:00:00Z"
}
```

`PREPARING` 상태에서는 `expires_at`을 null로 둘 수 있습니다. 체험 시작 시각은 `ACTIVE` 전환 시 서버가 결정합니다. 준비 작업에는 별도 타임아웃을 둡니다.

화면 접속 응답 예시:

```json
{
  "websocket_url": "wss://play.example.com/ws/desktop?lease_id=lease-example",
  "vnc_credentials": {
    "password": "<체험 전용 값>"
  }
}
```

`lease_id`는 연결을 현재 배정과 묶기 위한 식별자입니다. 인증 쿠키나 VNC 암호를 URL에 넣지 않습니다. noVNC가 VNC 암호를 사용하는 경우 소유권 확인 후 이 응답으로 전달하며, 암호는 로그와 캐시에서 제외합니다.

종료 요청은 이번 체험의 `lease_id`와 웹에서 선택한 응답을 포함할 수 있습니다. 지연 도착한 이전 체험의 종료 요청으로 현재 체험을 종료하면 안 됩니다. 점수 계산은 백엔드가 수행하며, 초기 MVP는 웹 설문 기반 결과임을 UI에 표시합니다.

## 화면 연결 인증: Nginx → 백엔드

`GET /internal/desktop-auth`

외부에서 직접 접근할 수 없는 내부 경로입니다. Nginx가 원본 쿠키, Origin, 원본 URI를 전달하고 외부에서 보낸 내부용 헤더는 덮어씁니다.

- `204`: 본인 소유권, 현재 lease, ACTIVE, 만료 전, 허용 Origin을 모두 만족.
- `401`: 브라우저 인증이 없거나 무효.
- `403`: 다른 소유자, 잘못된 lease/Origin, 비활성 또는 만료.

`auth_request` 인증 응답은 2xx/401/403으로 맞춥니다. 상태 정보용 409는 이 인증 경로에서 사용하지 않습니다. 이 검사는 연결 시점에 수행되므로 기존 연결의 종료는 별도 관리해야 합니다.

## 호스트 관리 API: 백엔드 → 에이전트

호스트 PC의 사설 인터페이스에서만 서비스합니다. 웹 서버의 접근만 허용하고, 서버 전용 `Authorization: Bearer` 토큰을 검사합니다. 브라우저에는 노출하지 않습니다.

| 메서드 | 경로 | 역할 |
| --- | --- | --- |
| GET | `/internal/health` | 에이전트와 지정 VM의 관측 상태 |
| POST | `/internal/vm/reset` | 지정 VM을 정지·복원·시작하는 작업 생성 |
| GET | `/internal/operations/{operation_id}` | 작업 상태와 준비 여부 조회 |

초기화 요청은 서버가 만든 `operation_id`만 받습니다. VM 경로, 스냅샷 이름, 명령문은 호스트의 고정 설정을 사용합니다. 동일 작업 ID는 기존 작업을 반환하고 다른 초기화가 진행 중이면 409를 반환합니다.

작업 상태는 `PENDING`, `RUNNING`, `SUCCEEDED`, `FAILED`입니다. `vmrun` 호출 성공과 게임 화면 준비 완료를 구분하며, 준비 확인이 끝난 경우에만 `SUCCEEDED`를 반환합니다.

## 구현 전 합의할 항목

- 결과 설문의 문항과 점수 규칙.
- 한 브라우저의 중복 탭과 재접속 시 이전 연결 정리 방식.
- VM 화면 준비 확인 방식과 제한 시간.
- 익명 체험 기록의 보관 기간.
