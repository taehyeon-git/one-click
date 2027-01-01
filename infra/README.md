# 인프라

배포 주 담당: @taehyeon-git. VM·스냅샷은 @iamgyun, 에이전트는 @harold820과 협업합니다. #27의 Pages 중계·Windows loopback relay와 #28의 호스트 에이전트 위에 #7 수명 관리와 화면 중계를 연결합니다.

#15 적용은 [운영 배포 절차](../docs/deployment-runbook.md)를 따릅니다. [운영 설정·서비스·Nginx 예시](production/)와 [읽기 전용 공개 경로 검사](pages/smoke.mjs)를 제공하며, 실제 적용·인수 결과는 [인수 기록 양식](../docs/verification/issue-15/acceptance-template.md)에 남깁니다. [기존 배포 기록](../docs/verification/issue-15/deployment-status.md)은 해당 확인 시점의 이력입니다.

[Pages Readiness](../.github/workflows/pages-readiness.yml)는 `main` 병합 후 원본 저장소에서 수동 실행하는 고정 QR Origin 검사입니다. 배포 environment·Secret·npm 설치·빌드·배포를 사용하지 않으며 실패 시에도 요약과 JSON artifact를 남깁니다(보관 7일). 병합 전에도 저장소 루트에서 `node infra/pages/smoke.mjs --origin=https://one-click-lcf.pages.dev --json`을 실행할 수 있고, 빈 VM 준비까지 요구하면 `--require-ready`를 추가합니다. 자세한 범위와 실행 순서는 [런북 §5](../docs/deployment-runbook.md#5-읽기-전용-준비-확인과-pages-수동-배포)를 따릅니다.

실제 Pages 배포는 **Frontend → publish=true**로 별도 수행합니다. 준비 검사 성공만으로 공개하지 않으며 실제 QR/WSS·#16 QA·#26 격리 인수가 모두 끝날 때까지 `PAGES_DEPLOY_ENABLED=false`와 #15 열린 상태를 유지합니다.

## 기본 연결 경로

```text
브라우저 React/noVNC
  ↕ 같은 Origin의 HTTPS / WSS
Cloudflare Pages Functions (/api/*, /ws/desktop 허용 목록)
  ↕ 고정 Funnel origin, 서버 Secret으로 X-Edge-Secret 덮어쓰기
FastAPI 127.0.0.1:8000
  ├─ /api/* → SQLite 세션·수명 관리
  ├─ /ws/desktop → 서버 소유 WebSocket/TCP bridge
  │                   → 고정 VNC_HOST:VNC_PORT
  │                   → Windows 127.0.0.1:5905 relay → VMware 127.0.0.1:5903
  └─ 사설 HTTP + Bearer → Windows 호스트 에이전트 :9000 → 고정 clean 복원
```

WSL 백엔드에서 Windows loopback relay를 쓰는 구성은 mirrored networking이 전제입니다. [프론트 연결 안내](../frontend/README.md), [호스트 에이전트](../vm-agent/README.md)를 함께 확인합니다. 게스트 주소와 VMware 호스트 주소를 구분하며, 컨테이너의 `127.0.0.1`은 해당 컨테이너임을 확인합니다.

Pages의 `/ws/desktop`은 **FastAPI의 같은 경로로 직접 중계**합니다. 별도 websockify로 우회하면 백엔드가 기존 연결을 닫았음을 확인할 수 없습니다. Nginx를 사용하는 경우에도 `/api/*`와 `/ws/desktop`을 같은 FastAPI로 전달하며 WebSocket Upgrade·원본 Origin·쿠키를 보존합니다.

이전 별도 서버 websockify → VMware 사설 주소:5901 구성은 대안 설계입니다. 사용하려면 인증뿐 아니라 기존 연결의 종료·완료 확인을 #7과 통합한 뒤 검증해야 합니다. [VM 로컬 기준](../docs/vm-clean-baseline.md)의 loopback:5903과 혼용하지 않습니다.

## 설정과 실행 순서

1. 공개 참가자 접속 전 #26의 공유·클립보드·드래그 격리를 적용하고 실제 VM 사전 점검을 통과시킵니다.
2. 참가자가 없을 때 검증한 `clean` 스냅샷과 게스트 앱 준비 서비스를 마련합니다. 준비 URL은 복원 후 실제로 응답해야 합니다.
3. Windows relay와 호스트 에이전트를 실행합니다. VNC는 loopback, 에이전트는 지정 백엔드가 접근 가능한 사설/루프백·Tailnet에만 수신합니다.
4. [백엔드 설정](../backend/README.md)에 고정 호스트·토큰·VNC 대상과 `LIFECYCLE_ENABLED=true`를 지정하고, 마이그레이션 후 단일 worker로 실행합니다. 시작 시 실제 초기화가 실행될 수 있습니다.
5. Pages에 고정 origin과 `ORIGIN_SHARED_SECRET`을 Secret으로 지정하고 백엔드에도 같은 값을 설정합니다. Pages는 브라우저의 `X-Edge-Secret`을 서버 값으로 덮어씁니다. 직접 origin 접근도 같은 secret을 검사합니다.
6. `PUBLIC_ORIGIN`을 참가자가 쓰는 Pages HTTPS Origin으로 맞추고 `COOKIE_SECURE=true`를 유지합니다. 실제 토큰·개인 키·환경값은 저장소나 `VITE_*`에 넣지 않습니다.
7. 서버가 자체 요청한 초기화의 `SUCCEEDED`/`ready:true`를 확인해 READY가 된 뒤 같은 Origin의 QR 주소로 접속합니다.

## 종료와 장애 경계

종료 API와 서버 만료 감시는 사용권을 무효화하고 `RESETTING`으로 전환합니다. FastAPI는 소유한 WebSocket/VNC 작업을 종료하고 정리를 확인한 뒤에만 에이전트 초기화를 요청합니다. 응답 유실 시 같은 작업 ID를 사용하며 health 준비 응답만으로 다음 참가자를 배정하지 않습니다.

백엔드가 재시작되면 진행 중 사용권은 중단 기록으로 남고 기존 초기화 작업을 복구합니다. 실패·기한 초과는 ERROR로 남습니다. 운영자가 원인을 해결한 뒤 로컬에서 `uv run --locked python -m app.lifecycle_cli retry-reset`으로 새 작업을 예약합니다. 실행 중인 worker가 성공을 확인하기 전까지 재배정하지 않습니다.

한 로컬 SQLite를 사용하는 수명 관리 프로세스는 하나만 실행합니다. 여러 서버나 다른 DB로 같은 VM을 동시에 관리하지 않습니다. VNC·에이전트·게스트 준비 서비스는 공인망에 직접 열지 않고 지정 운영 경로만 허용합니다.

## 배포 완료 전 확인

- 실제 HTTPS/WSS·Pages/Funnel 경로, 인증서와 서비스 시작·중지·장애 복구 절차.
- 직접 종료·시간 만료·연결 끊김 유예 각각에서 기존 화면/TCP 연결 종료 후 복원이 시작되는지 확인.
- 복원 후 이전 참가자의 게스트 데이터·열린 화면이 초기 상태이며 다음 참가자가 조작할 수 있는지 확인.
- 에이전트·백엔드 재시작과 초기화 실패 후 재배정 차단·운영 복구 확인.
- 게임 점수는 #13, 전체 게임은 #14, 공개 배포 완료는 #15, 연속 체험은 #16에서 검증.

자동 테스트는 실제 VM 복원·입력 제거의 현장 검증을 대신하지 않습니다. 결과는 [시연 체크리스트](../docs/demo-checklist.md)에 기록합니다.
