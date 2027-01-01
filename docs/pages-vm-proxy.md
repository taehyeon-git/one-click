# Cloudflare Pages에서 VM 화면 중계

PR #24의 noVNC 화면은 같은 출처의 `/api/*`와 `/ws/desktop`을 사용한다. `frontend/functions/`는 이 두 경로를 고정된 Tailscale Funnel 주소로 전달한다. VM 디스크나 스냅샷을 Pages에 업로드하지 않는다.

서버 업데이트·마이그레이션·서비스 운영·복구는 [#15 운영 배포 절차](deployment-runbook.md), 실서버 인수 증빙은 [인수 기록 양식](verification/issue-15/acceptance-template.md)을 사용한다. [배포 기록](verification/issue-15/deployment-status.md)은 해당 확인 시점의 이력이며 실제 운영 배포 완료 기록이 아니다.

```text
참가자 브라우저 → Pages (React + Functions)
                 → HTTPS/WSS Funnel → 서버의 인증 프록시
                 → FastAPI /ws/desktop → 전용 VMware VM
```

## 원본 저장소에서 기존 Pages로 배포

[Frontend 워크플로](../.github/workflows/frontend.yml)는 `taehyeon-git/one-click`의 `main`에서 기존 Pages 프로젝트로 배포한다. 포크를 갱신하거나 QR 주소를 바꿀 필요가 없다. 프론트엔드와 Pages Functions만 배포한다. FastAPI, DB 마이그레이션, 호스트 에이전트와 VMware는 gyoun이 별도로 관리한다.

### 1. 기존 Pages 프로젝트의 운영 브랜치 전환

포크의 `main`이 예기치 않게 운영 주소에 배포되지 않도록 **포크 자동 배포를 먼저 끈다.** 기존 Pages 프로젝트와 도메인은 유지한다.

1. gyoun이 현재 정상 배포의 커밋과 QR 주소를 기록하고 Cloudflare의 **Workers & Pages → 기존 프로젝트 → Settings → Build → Branch control**을 연다.
2. Production branch는 `taehyeon-main`으로 둔 채 **Enable automatic production branch deployments**를 끈다. **Preview branch**도 **None**으로 설정하고 저장한다. [Cloudflare 자동 배포 중지 안내](https://developers.cloudflare.com/pages/configuration/git-integration/#disable-automatic-deployments)
3. 자동 배포가 꺼진 것을 확인한 뒤 **Production branch**를 `taehyeon-main`에서 `main`으로 변경하고 저장한다. [Cloudflare 운영 브랜치 설정 안내](https://developers.cloudflare.com/pages/configuration/git-integration/github-integration/#custom-branches)
4. **Branch control**을 다시 열어 운영 브랜치가 `main`, 포크 자동 운영 배포가 꺼짐, Preview branch가 **None**인지 확인한다. 세 설정이 모두 맞아야 4절의 첫 수동 배포를 진행한다.
5. 아래 표의 두 런타임 설정을 기존 Pages Production 환경에 유지한다. 배포용으로 해당 계정에만 `Account → Cloudflare Pages → Edit` 권한을 가진 전용 API 토큰을 준비한다. 토큰을 이슈, 채팅, 저장소 파일이나 빌드 변수에 남기지 않는다. [Cloudflare CI 인증 설정](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)

### 2. 원본 GitHub 저장소 설정

**Settings → Environments**에서 `pages-production`을 생성한다. Deployment branches and tags는 브랜치 `main`만 허용하고 다음 세 값을 **Environment secrets**로 등록한다. PR 검증과 npm 설치에는 배포 키가 필요 없다.

| Environment secret | 값 |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | 기존 프로젝트 소유 계정 ID |
| `CLOUDFLARE_PROJECT_NAME` | 기존 프로젝트 이름. URL과 도메인 제외 |
| `CLOUDFLARE_API_TOKEN` | 위에서 만든 전용 배포 토큰 |

**Settings → Secrets and variables → Actions → Variables**에서 아래 항목을 **Repository variables**로 관리한다. 빌드는 `pages-production`에 진입하기 전에 실행되므로 Pages 대시보드에만 저장한 빌드 값은 전달되지 않는다.

| Repository variable | 적용 시점 |
| --- | --- |
| `VITE_INPUT_RECORDING_ENABLED` | 기존 데모와 같은 값을 빌드에 사용한다. 미설정 시 기존 동의 화면을 유지한다. [프론트 설정](../frontend/README.md#체험-화면) 참고 |
| `PAGES_DEPLOY_ENABLED` | 실제 QR/WSS·#16 QA·#26 격리 인수가 끝날 때까지 `false`로 유지한다. 첫 smoke 성공만으로 활성화하지 않는다. `true`로 설정하면 이후 배포 대상 파일이 바뀐 `main` 푸시에서 자동 배포한다. |

### 3. 배포 없는 준비 확인

[Pages Readiness](../.github/workflows/pages-readiness.yml)는 고정 QR Origin의 읽기 전용 검사다. `main`에 병합된 뒤 원본 저장소 **Actions → Pages Readiness → Run workflow → main**에서 실행하며 `require_ready` 기본값은 `false`다. 배포 environment·Secret·npm 설치·빌드·Pages 업로드 없이 실행하고 probe 실패 시에도 요약과 정제된 JSON artifact를 남긴다(보관 7일). 병합 전 로컬 CLI 실행, 출력 항목과 검사 범위는 [런북 §5](deployment-runbook.md#5-읽기-전용-준비-확인과-pages-수동-배포)를 따른다.

Pages Readiness 성공은 실제 WSS 화면·VM 복원 인수가 아니다. 수동 Pages 배포는 `Frontend`의 `publish=true`로 수행하며 아래 준비가 완료된 운영자 검증 창에서 실행한다.

### 4. 첫 배포와 운영 확인

1. 참가자가 없을 때 서버와 웹의 호환성을 확인한다. API나 DB 변경이 함께 필요한 경우 자동 배포를 잠시 끄고 gyoun과 서버 반영 시점을 맞춘다.
2. [런북 §1~5](deployment-runbook.md)의 서버 준비·마이그레이션·검증 접근, 1절의 브랜치 설정과 2절의 배포 키를 확인한 뒤 원본 저장소 **Actions → Frontend → Run workflow**에서 `main`을 선택한다. 첫 수동 배포는 `PAGES_DEPLOY_ENABLED=false`를 유지한 채 운영 배포 체크박스(`publish=true`)를 선택하고 실행한다. 체크하지 않으면 검증만 수행한다. 이 변수는 수동 publish를 차단하지 않는다.
3. Windows와 Ubuntu 검증이 모두 통과하면 Ubuntu에서 빌드한 `dist`를 같은 커밋의 `frontend/functions/`와 함께 배포한다. [Wrangler가 Functions를 찾도록](https://developers.cloudflare.com/pages/get-started/direct-upload/#functions) 작업 디렉터리는 `frontend/`로 유지한다. 배포 시작 전 최신 `main`과 웹 관련 파일이 다르거나 기존 프로젝트의 운영 브랜치가 `main`이 아니면 중단한다.
4. Cloudflare의 운영 커밋과 실행 SHA를 대조하고 **기존 QR 주소**에서 [런북 §6](deployment-runbook.md#6-실기-검증과-완료-조건)의 실제 QR/WSS·#16 QA·#26 격리 인수와 증빙을 모두 마친 뒤 원본 저장소의 `PAGES_DEPLOY_ENABLED`를 `true`로 설정한다. Cloudflare의 포크 자동 배포는 계속 꺼 둔다. `frontend/**`, `infra/pages/**`, `.github/workflows/frontend.yml`이 대상이다. 변수만 바꿨을 때는 새 수동 실행으로 반영한다.
5. 장애가 나면 원본 저장소의 `PAGES_DEPLOY_ENABLED`를 `false`로 설정하고 진행 중이거나 대기 중인 배포를 취소한 뒤 종료를 확인한다. 변수만 끄면 이미 실행된 배포가 롤백을 덮을 수 있다. Pages의 **Deployments**에서 이전 정상 운영 배포의 **Rollback to this deployment**를 선택한다. [Cloudflare 롤백 안내](https://developers.cloudflare.com/pages/configuration/rollbacks/). 제공 커밋과 공개 경로를 다시 확인하고 서버 변경은 별도로 복구한다. 수정 후 최신 `main`에서 새 워크플로를 실행한다.

## Pages 런타임 설정

기존 프로젝트의 Production 환경에 다음 두 값을 설정한다.

| 이름 | 종류 | 내용 |
| --- | --- | --- |
| `UPSTREAM_ORIGIN` | 환경 변수 | 고정된 `https://<기기>.<tailnet>.ts.net` Funnel Origin. 경로와 포트를 넣지 않는다. |
| `ORIGIN_SHARED_SECRET` | Secret | 서버의 인증 프록시와 공유하는 32자 이상의 임의 문자열. 공백·제어 문자가 없는 표시 가능한 ASCII만 허용한다. 저장소와 클라이언트 빌드에 넣지 않는다. |

Functions는 허용된 API 경로와 메서드만 전달하고, 브라우저가 보낸 `X-Edge-Secret`은 버린 뒤 서버에 저장된 Secret으로 덮어쓴다. `/ws/desktop`은 같은 출처의 WebSocket Upgrade만 전달한다. Funnel 앞의 프록시는 Secret이 없거나 다르면 거부하고, 백엔드의 `PUBLIC_ORIGIN`은 참가자가 여는 Pages Origin으로 설정해야 한다.

Windows 호스트에서는 고정 루프백 릴레이가 `127.0.0.1:5905`를 `127.0.0.1:5903`의 전용 VMware VNC로 전달한다. WSL 쪽 화면 브리지는 5905에 연결해야 한다. 이 루프백 경로는 WSL 2의 **mirrored 네트워킹 모드**를 전제로 한다. 기본 NAT 모드에서는 WSL의 `127.0.0.1`이 Windows 호스트의 루프백을 가리키지 않으므로 그대로 작동하지 않는다. NAT 환경은 별도의 사설 주소와 방화벽·전달 설정을 설계해야 하며, 이 릴레이를 공개 인터페이스에 바인딩해서 해결하지 않는다.

검증한 개발 환경은 Windows 11 Home 빌드 26300, WSL 2.6.3, Ubuntu 22.04.5 LTS이다. Windows의 `%USERPROFILE%\.wslconfig`에 아래 설정을 두고 WSL을 재시작한 뒤, Windows 릴레이가 실행된 상태에서 WSL 안에서 RFB 배너를 확인한다.

```ini
[wsl2]
networkingMode=mirrored
```

```bash
python3 -c "import socket; s=socket.create_connection(('127.0.0.1',5905),3); print(s.recv(12)); s.close()"
# 기대값: b'RFB 003.008\n'
```

## 공개 경로 확인

[서버 운영 안내](../infra/README.md)에 따라 `/ws/desktop`이 FastAPI의 동일 경로로 전달되는지 확인한다. Pages 배포 성공 후 실제 서버와 VM의 연동 검증은 [#15](https://github.com/taehyeon-git/one-click/issues/15)에서 기록한다.

1. Funnel의 `/api/availability`에 Secret 없이 요청하면 **403**으로 거부되는지 확인한다. Secret을 명령줄이나 증빙에 넣지 않는다.
2. Pages의 `/api/availability`가 **HTTP 200**을 반환하고 JSON에 팀 백엔드 계약의 `state`와 `available` 필드가 있는지 확인한다. 오류 JSON도 응답할 수 있으므로 JSON 파싱 성공만으로 통과 처리하지 않는다.
3. 참가자 쿠키·CSRF가 Pages Origin에서 유지되고, `ACTIVE` 사용권만 `/ws/desktop`에 연결되는지 확인한다.
4. 종료 또는 만료 시 기존 WebSocket을 닫고 전용 VM을 검증된 스냅샷으로 복원한 뒤 `READY`로 돌아오는지 확인한다.

`npm run preview`는 정적 빌드만 실행한다. Functions의 로컬 시험에는 Pages 개발 서버 또는 `node --test tests/pages-proxy.test.mjs`를 사용한다.

Frontend 배포 워크플로 마지막 단계는 `node infra/pages/smoke.mjs --origin=https://one-click-lcf.pages.dev`와 같은 읽기 전용 경로 검사를 수행한다(직접 실행 시 저장소 루트 기준). 실패하면 업로드가 성공했어도 배포 작업은 실패한다. 별도 Pages Readiness 또는 로컬 CLI의 `--json`으로 배포 없이 같은 경로를 확인할 수 있다. 이 검사는 세션·VM 사용권을 만들지 않으며 실제 WSS·탭 교체·복원을 검증하지 않는다. 빈 VM 입장 준비까지 확인하려면 `--require-ready`를 추가한다. 일반 smoke는 `ACTIVE`/`RESETTING`/`ERROR`도 라우팅 검사로 통과할 수 있다.
