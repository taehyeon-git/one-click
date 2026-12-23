# 구조 설계

상태: 구현 전 제안. VMware 제품 종류와 버전은 팀에서 확인해야 합니다. 여기서는 Windows 호스트의 VMware Workstation Pro를 가정합니다.

## 배치

| 위치 | 구성 요소 | 비고 |
| --- | --- | --- |
| 사용자 기기 | 브라우저, React, noVNC | QR은 웹 페이지 링크만 제공 |
| 웹 서버 | Nginx, FastAPI, SQLite, websockify | 단일 서버와 한 개의 세션 관리 작업 루프로 시작 |
| VMware 호스트 PC | Workstation, VNC, 관리 에이전트, vmrun | 체험 VM 1대를 소유 |
| 체험 VM 내부 | 체험 앱, 가짜 파일, 예시 입력 | 운영 서버와 독립된 체험 환경 |

웹 서버와 호스트 PC는 Tailscale 같은 사설망으로 연결합니다. 호스트 PC의 VNC 5901과 에이전트 9000은 웹 서버에서만 접근하도록 제한합니다. 공개 애플리케이션 진입점은 HTTPS입니다.

VMware의 VNC를 사용하면 연결 대상은 호스트 PC의 IP입니다. websockify가 다른 컴퓨터에 있다면 `127.0.0.1:5901`을 대상으로 지정하면 안 됩니다.

## 화면과 관리 경로

```text
화면 / 입력:
브라우저 noVNC ↔ Nginx ↔ websockify ↔ 호스트 VNC ↔ 체험 VM

세션 / 결과:
브라우저 ↔ Nginx ↔ FastAPI ↔ SQLite

초기화:
FastAPI → 인증된 호스트 에이전트 → vmrun → 고정된 VM
```

화면 전송은 VNC 프로토콜을 그대로 중계합니다. 게임의 시작·종료·설문·결과는 별도 API로 처리합니다. 초기 MVP 결과는 사용자가 웹에서 선택한 응답으로 산출하고, VM 내부 활동의 자동 채점은 후속 범위로 둡니다.

## 단일 VM 상태

```mermaid
stateDiagram-v2
    [*] --> RESETTING: 서비스 시작 시 상태 확인
    RESETTING --> READY: 초기화와 준비 확인 성공
    RESETTING --> ERROR: 실패 또는 타임아웃
    READY --> PREPARING: 사용권 원자적 배정
    PREPARING --> ACTIVE: 화면 연결 준비 완료
    PREPARING --> RESETTING: 준비 실패 또는 취소
    ACTIVE --> RESETTING: 종료 또는 만료
    ERROR --> RESETTING: 운영자 재시도
```

- `READY`만 새 참가자에게 배정할 수 있습니다.
- `PREPARING`, `ACTIVE`, `RESETTING`, `ERROR`에서 다른 참가자는 조작권을 얻을 수 없습니다.
- 상태 확인과 배정은 하나의 SQLite 트랜잭션으로 처리합니다. DB 잠금 충돌은 제한적으로 재시도하거나 재시도 가능한 오류로 반환합니다.
- 익명 브라우저 세션과 VM 사용권을 구분합니다. QR 접속만으로 VM을 배정하지 않습니다.
- 같은 브라우저의 중복 시작 요청은 기존 사용권을 반환합니다.
- VM은 고정된 `demo-01`이며 매번 새로 만드는 대신 사용권의 `lease_id`를 갱신합니다.

## 세션과 연결 수명

1. 페이지 진입 시 익명 브라우저 세션을 만들고 HttpOnly 쿠키를 발급합니다.
2. 시작 버튼에서 단일 VM 사용권을 배정합니다.
3. 준비가 끝나면 서버 시각 기준의 만료 시각과 화면 연결 주소를 반환합니다.
4. WebSocket 연결 직전에 쿠키, 사용권 소유자, `lease_id`, `ACTIVE` 상태, 만료 시각, Origin을 확인합니다.
5. 새로고침은 기존 사용권으로 복귀합니다. 한 사용권의 제어 연결은 하나만 유지하고 재연결 시 이전 연결을 정리합니다.
6. 예시 체험 시간은 300초, 연결 끊김 유예는 60초입니다. 팀이 확정하기 전의 기본값이며 재접속해도 전체 제한 시간은 늘어나지 않습니다.
7. 브라우저가 종료 요청을 보내지 않아도 서버의 감시 작업이 만료를 처리합니다.

프론트엔드의 버튼 비활성화나 noVNC의 공유 옵션만으로 단일 참가자 제한을 구현하지 않습니다. 서버의 사용권 검증과 연결 관리가 기준입니다.

## 종료와 복원

1. 배정 상태를 `RESETTING`으로 변경하고 해당 사용권의 새 연결을 차단합니다.
2. 기존 WebSocket과 VNC 연결이 실제로 종료됐는지 확인합니다.
3. 웹 API에서 수집한 체험 결과를 저장합니다.
4. 에이전트가 체험 VM을 정지하고 `clean` 스냅샷을 복원합니다.
5. VM을 시작하고 체험 화면 준비를 확인합니다.
6. 성공한 경우에만 사용권을 정리하고 `READY`로 변경합니다.

인증 쿠키를 폐기하는 것만으로 이미 열린 WebSocket은 종료되지 않습니다. MVP에서는 전용 websockify 서비스의 모든 연결 처리 프로세스를 종료·재시작하는 방법을 사용할 수 있습니다. 이 작업의 완료를 확인한 후 VM을 다음 참가자에게 배정해야 합니다.

에이전트의 초기화 요청은 작업 ID로 중복 실행을 방지합니다. API가 응답을 잃었을 때 같은 작업 ID를 조회하거나 재사용합니다. 서버가 재시작하면 이전 사용권과 연결을 먼저 정리하고 초기화 완료 전에는 접속을 받지 않습니다.

## 체험 환경 경계

- 체험 앱은 가짜 파일과 지정된 연습 입력만 사용합니다.
- 게스트의 공유 폴더, 호스트 클립보드 연동, 불필요한 외부 통신을 끕니다.
- 호스트 관리 에이전트는 VM 내부에 설치하지 않습니다.
- 에이전트는 설정된 VM 경로와 스냅샷만 사용하며 임의 명령 실행 API를 제공하지 않습니다.
- 브라우저가 VNC 주소나 에이전트 주소를 지정할 수 없습니다.
- VNC 암호를 noVNC에 전달한다면 체험용으로 분리합니다. 호스트 로그인이나 VM 관리 계정 암호를 전달하지 않습니다.
- 쿠키, 토큰, VNC 암호, 입력 내용은 로그에 기록하지 않습니다.

## 참고

- [noVNC API](https://novnc.com/noVNC/docs/API.html)
- [websockify](https://github.com/novnc/websockify)
- [Nginx 인증 하위 요청](https://nginx.org/en/docs/http/ngx_http_auth_request_module.html)
- [Nginx WebSocket 중계](https://nginx.org/en/docs/http/websocket.html)
- [Tailscale 장치 연결](https://tailscale.com/docs/how-to/connect-to-devices)
- [SQLite 트랜잭션](https://www.sqlite.org/lang_transaction.html)
