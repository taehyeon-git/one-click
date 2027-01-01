# #15 운영 배포 절차

담당: GitHub·Pages는 @taehyeon-git, 실제 VMware 호스트는 @iamgyun, 호스트 에이전트는 @harold820과 확인한다. 실행 결과는 [인수 기록 양식](verification/issue-15/acceptance-template.md)과 [실제 VM 체크리스트](demo-checklist.md)에 남긴다. [기존 배포 기록](verification/issue-15/deployment-status.md)은 해당 확인 시점의 이력이다.

저장소의 배포 준비와 운영 인수는 별개다. 설정·코드 병합·운영 적용의 확인 시점은 [배포 기록](verification/issue-15/deployment-status.md)에서 구분한다. 실제 QR/WSS·#16 QA·#26 격리 증빙이 모두 확인되기 전까지 #15를 열어 두고 `PAGES_DEPLOY_ENABLED=false`를 유지한다.

## 연결 경계

```text
기존 QR → https://one-click-lcf.pages.dev
        → Pages Functions /api/*, /ws/desktop
        → 고정 HTTPS/WSS Funnel
        → [기존 Nginx가 있으면 127.0.0.1:8080]
        → FastAPI 127.0.0.1:8000
          ├─ 단일 SQLite / 단일 worker
          ├─ Windows relay 127.0.0.1:5905 → VMware 127.0.0.1:5903
          └─ Windows 호스트 에이전트 사설 주소:9000
```

현재 서버의 실제 프로세스·경로·Funnel 대상을 기록한 뒤 예시를 적용한다. 이미 Funnel이 FastAPI로 직접 연결된다면 Nginx 추가가 필수는 아니다. 어느 경로든 FastAPI가 `X-Edge-Secret`을 검증하고 `/ws/desktop` 연결을 소유해야 한다. 별도 websockify 우회나 `limit_conn 1`로 새 탭을 먼저 차단하지 않는다.

Windows와 WSL이 같은 호스트일 때만 mirrored networking으로 위 루프백 구성이 성립한다. FastAPI가 다른 서버라면 에이전트·VNC 대상의 사설 주소와 지정 서버만 허용하는 방화벽을 먼저 확정한다. 5903·5905·9000을 Funnel이나 공인 인터페이스에 공개하지 않는다.

## 1. GitHub와 Cloudflare 준비

1. [GitHub pages-production 환경](https://github.com/taehyeon-git/one-click/settings/environments)의 배포 규칙을 **Branch / main 하나**로 제한한다.
2. 같은 환경의 Secrets에 `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_PROJECT_NAME`, `CLOUDFLARE_API_TOKEN`을 등록한다. 프로젝트 이름은 기존 프로젝트에서 확인한다. 토큰은 해당 계정의 **Account → Cloudflare Pages → Edit**로 제한하고 사용자가 Secret 입력 화면에 직접 등록한다. 채팅·이슈·파일로 전달하지 않는다. [Cloudflare 공식 CI 설정](https://developers.cloudflare.com/pages/how-to/use-direct-upload-with-continuous-integration/)
3. Repository variable `PAGES_DEPLOY_ENABLED=false`를 §6의 실제 인수 완료까지 유지한다. 첫 smoke 성공만으로 바꾸지 않는다. 이 값은 수동 배포까지 금지하지 않으므로 준비 전에는 `publish=true` 실행을 하지 않는다.
4. `VITE_INPUT_RECORDING_ENABLED=true`는 기존 동의 화면을 유지한다. 이 변수는 실제 기록 프로그램을 실행하거나 중지하지 않는다. 운영자가 현재 VM 이미지에 입력 기록 기능이 없음을 확인한 경우에만 `false`로 빌드한다. #10의 현재 합의 범위는 **명시적으로 동의한 참가자에게 배정된 VM의 Windows 입력**이며 휴대폰·호스트·다른 VM 입력은 제외한다. 기존 안내의 “지정 연습 입력”만으로 이 범위를 설명했다고 간주하지 않고, 공개 전 실제 동의 문구·동작·종료 후 삭제 조건이 합의와 일치하는지 확인한다.
5. Cloudflare의 현재 정상 Deployment/커밋을 기록한다. 포크 자동 Production 배포를 끄고 Preview branch를 `None`으로 지정한 뒤 Production branch를 `main`으로 전환한다. 기존 Pages 프로젝트와 QR 주소를 유지한다. [상세 화면 순서](pages-vm-proxy.md#1-기존-pages-프로젝트의-운영-브랜치-전환)
6. Pages **Production 런타임**에 고정 `UPSTREAM_ORIGIN=https://<기기>.<tailnet>.ts.net`과 Secret `ORIGIN_SHARED_SECRET`을 설정한다. 후자는 FastAPI와 같아야 하며 GitHub 빌드 변수나 `VITE_*`에 넣지 않는다. Preview 환경에 운영 에이전트 접근을 추가하지 않는다.

## 2. iamgyun 서버의 기존 상태 기록

아래 실제 값과 토큰을 이슈에 붙이지 말고 커밋·버전·일치 여부·검증 결과만 기록한다.

- FastAPI 실행 위치·사용자·커밋, Python/uv 버전, 서비스 이름과 worker 수.
- 실제 `DATABASE_PATH`, 호스트의 `HOST_AGENT_DB_PATH`, 마지막 정상 백업. 새 체크아웃을 이유로 빈 DB를 만들지 않는다.
- `PUBLIC_ORIGIN`과 QR Origin 일치, Secure 쿠키·운영 모드·공유 Secret 일치 여부.
- Funnel 대상, Nginx 사용 여부, `/api/*`와 `/ws/desktop`의 실제 전달 대상. `tailscale funnel status`는 운영자만 조회한다.
- 전용 VM·`clean` 스냅샷·5903 리스너 소유·5905 relay·9000 에이전트의 수신 범위.
- 복원 후에도 실행되는 **게스트 앱 준비 서비스**의 HTTP 200 / `{"ready":true}`. 백엔드 `/api/ready`로 대체하지 않는다. 현재 저장소는 이 게스트 서비스를 제공하지 않는다.
- 복원되는 게스트 Windows의 시스템(Machine) 환경변수 `ONECLICK_PUBLIC_ORIGIN`이 QR과 같은 canonical HTTPS Origin인지 확인한다. 현재 QR 기준 `https://one-click-lcf.pages.dev`이며 경로·쿼리·후행 `/`를 넣지 않는다. [시나리오 운영자 설정](../scenarios/oneclick/README.md#운영자-설정)에 따라 설정을 `clean` 스냅샷에 반영하고 복원 후에도 확인한다. EXE는 시작 시 한 번만 읽으므로 값을 바꾸면 EXE를 재실행한다.

호스트 에이전트는 `.env`를 자동으로 읽지 않는다. [vm-agent 설정](../vm-agent/README.md#실행-설정)을 호스트의 기존 서비스/실행 계정 환경에 적용한다. `VMRUN_PATH`, `VMX_PATH`, `VM_READY_URL`, `HOST_AGENT_TOKEN`, 절대 `HOST_AGENT_DB_PATH`를 확인한다. Windows relay와 에이전트는 한 인스턴스만 유지하고, 실제 서버에서 검증한 서비스 관리자 또는 작업 스케줄러의 시작·종료 방법을 기록한다.

## 3. 백엔드 업데이트: 정지 → 백업 → 마이그레이션

**참가자가 없는 점검 시간에 운영자가 실행**한다. 서버 시작은 실제 VM 복원을 유발한다. Pages 워크플로는 FastAPI·DB·Windows 호스트를 갱신하지 않는다.

1. Pages 자동 배포를 끄고 진행 중/대기 중 배포 실행도 종료 여부를 확인한다. 새 체험 접수를 중지하고 기존 참가자의 정상 종료·복원을 마친 뒤 공개 경계에서 참가자 진입을 점검 모드로 닫는다. 홈페이지뿐 아니라 `/api/*`, `/ws/desktop`과 그 밖의 참가자 진입 경로도 포함한다. §5에서 운영자 검증 접근을 준비하기 전까지 닫아 둔다.
2. 기존 FastAPI 서비스를 정지하고 프로세스·8000 포트가 실제로 내려갔는지 확인한다. `LIFECYCLE_ENABLED=false`인 다른 서버를 병행 실행하지 않는다.
3. SQLite 백업 도구로 백엔드 DB를 백업하고 백업의 **원본 DB 파일**을 운영자 기록에 남긴다. 에이전트 갱신 시에는 초기화 작업이 없는 상태에서 에이전트도 정지하고 저널을 별도로 백업한다. WAL/SHM/journal을 임의 삭제하거나 실행 중인 DB 본체만 복사하지 않는다.
4. 검토·병합한 배포 커밋을 체크아웃한다. [운영 설정 예시](../infra/production/backend.env.example)로 기존 `backend/.env`를 보완한다. 기존 파일·DB 경로를 덮어쓰지 않고 Secret 읽기 권한을 실행 계정으로 제한한다.
5. **upgrade 전에** 서비스와 같은 실행 계정·작업 디렉터리·`backend/.env`·환경변수에서 실제 적용되는 `Settings.database_path`를 다시 확인한다. 환경변수가 `.env`를 덮어쓸 수 있으므로 설정 파일의 문자열만 비교하지 않는다. 경로를 해석한 기존 파일이 존재하고 3단계에서 백업한 **원본 DB 파일**과 같은 파일인지 확인한다. 백업 사본을 가리키거나 새 빈 DB를 만들지 않는다. 일치를 확인할 수 없으면 중단한다.
6. Python 3.14 / uv 0.14.0으로 서버 계정에서 아래 블록 전체를 실행한다. DB 디렉터리는 서비스 계정이 쓰기 가능해야 한다. 명령과 서비스가 같은 `.venv`와 `.env` 및 환경변수를 사용해야 한다. 어느 명령이든 실패하면 블록이 즉시 실패하며 **§4 서비스 시작으로 넘어가지 않는다**. 마지막 점검의 PASS만으로 앞선 실패를 무시하지 않는다.

```bash
(
set -e
cd /srv/one-click/backend  # 실제 기존 배포 경로로 변경
uv sync --locked --no-dev
uv run --locked --no-dev alembic upgrade head
uv run --locked --no-dev alembic current
uv run --locked --no-dev alembic check
uv run --locked --no-dev python -m app.deploy_check
)
```

현재 체인은 `0003_lifecycle → 0004_desktop_heartbeat → 0005_answers`다. 점검 도구는 숫자를 고정하지 않고 배포 커밋의 migration head와 DB를 비교한다. 운영 모드·HTTPS·Secure 쿠키·공유 Secret·lifecycle 활성·API 문서 비활성·기존 스키마를 확인한다. DB를 생성/수정하거나 서버·VM·에이전트를 시작하지 않으며 설정값·토큰·DB 경로를 출력하지 않는다.

`DATABASE_JOURNAL_PRESENT`/`DATABASE_JOURNAL_MODE`면 모든 DB 사용자를 정지하고 운영자가 저널/WAL 모드를 확인한다. 도구는 삭제·체크포인트·수리를 하지 않는다. 정지 상태의 사전 점검용이며 운영 중 DB 변경과 동시에 실행하지 않는다. Python 모듈 캐시는 생성될 수 있다.

## 4. 서비스와 프록시 적용

§3의 전체 블록이 성공한 경우에만 진행한다. Linux/WSL systemd를 쓴다면 [백엔드 unit 예시](../infra/production/one-click-backend.service)의 사용자·경로를 기존 서버에 맞춘다. `oneclick` 계정과 `/srv/one-click`, `/var/lib/one-click`은 자동 생성되지 않는다. 계정·권한·WSL systemd 지원을 먼저 확인한다. 기존 프로세스 관리자가 있으면 중복 설치하지 않고 같은 사전 점검·단일 worker 조건을 적용한다.

```bash
# 운영자가 unit을 검토해 /etc/systemd/system/에 설치한 이후
(
set -e
sudo systemd-analyze verify /etc/systemd/system/one-click-backend.service
sudo systemctl daemon-reload
sudo systemctl start one-click-backend
sudo systemctl status one-click-backend --no-pager
)
```

unit 검증·재로딩·시작·상태 확인 중 하나라도 실패하면 원인을 해결할 때까지 이후 절차를 중단하고 공개 참가자 진입 차단을 유지한다. unit은 시작 전에 `app.deploy_check`를 실행하고 한 worker만 시작한다. `--reload`는 쓰지 않는다. Windows relay → 에이전트 → FastAPI 순으로 준비하고, 백엔드가 요청한 초기화 작업의 `SUCCEEDED / ready:true` 확인 후 READY로 판정한다. 에이전트 health만으로 READY를 강제하지 않는다. 호스트 재부팅 뒤 Windows 작업과 WSL 서비스의 재실행도 검증한다.

Nginx가 필요하면 [루프백 프록시 예시](../infra/production/nginx.conf)를 기존 `http {}` 문맥에 통합하고 `sudo nginx -t`를 통과시킨 뒤 reload한다. `/ws/desktop`의 Upgrade·Origin·Cookie를 보존하고 `/api/*`와 같은 FastAPI로 전달한다. `limit_conn 1`, 공인 VNC, 별도 websockify를 추가하지 않는다. [Nginx WebSocket 설정](https://nginx.org/en/docs/http/websocket.html)

Funnel 대상은 기존 설정과 다른 서비스 충돌 여부를 확인한 후 변경한다. Nginx 예시는 같은 호스트의 `http://127.0.0.1:8080` 대상이며, FastAPI 직결이 검증됐다면 기존 `8000` 대상을 유지할 수 있다. 직접 Funnel의 `/api/availability`에 Secret 없이 요청하면 **403**이어야 한다. Secret을 curl 명령줄·로그에 넣지 않는다. [Funnel 명령 안내](https://tailscale.com/docs/reference/tailscale-cli/funnel)

## 5. 읽기 전용 준비 확인과 Pages 수동 배포

### 배포 없이 준비 상태 확인

[Pages Readiness 워크플로](../.github/workflows/pages-readiness.yml)는 기존 QR Origin `https://one-click-lcf.pages.dev`만 읽기 전용으로 확인한다. 이 워크플로가 `main`에 병합된 뒤 **Actions → Pages Readiness → Run workflow → main**으로 실행한다. 원본 저장소의 `main` 수동 실행만 허용하며 `require_ready`는 기본 `false`다. 배포 environment·Secret·npm 설치·빌드·Pages 업로드를 사용하지 않는다. 참가자 진입 차단 중에는 허용된 검증 접근 범위에서만 실행하며, 검사를 통과시키려고 공개 차단을 풀지 않는다.

병합 전에도 이 브랜치를 체크아웃한 저장소 루트에서 같은 검사를 실행할 수 있다. Node 24 이상이며 추가 패키지는 필요 없다.

```bash
node infra/pages/smoke.mjs --origin=https://one-click-lcf.pages.dev --json
# 빈 VM의 입장 준비 상태도 요구할 때 별도로 실행
node infra/pages/smoke.mjs --origin=https://one-click-lcf.pages.dev --json --require-ready
```

`--json`은 `schema_version`, `checked_at`, `origin`, `require_ready`와 검사 결과 `ok`, `attempts`, `checks`, 그리고 확인된 경우 `availability`, `ready`를 내보낸다. 응답 원문·쿠키·Secret은 포함하지 않는다. Actions는 probe 실패 시에도 요약과 정제된 JSON artifact를 남기며 artifact 보관기간은 7일이다. 인수 기록에는 실행 URL·확인 시각·결과를 남기고 필요한 JSON 증빙은 만료 전에 보관한다. 성공은 실제 WSS 화면·탭 교체·복원 인수의 증거가 아니다.

### Frontend로 수동 배포

기존 [Frontend 워크플로](../.github/workflows/frontend.yml)의 `publish=true`는 테스트·빌드 후 Pages를 실제로 변경한다. 위 Pages Readiness와 별도이며 §1~4의 준비와 아래 검증 접근 확보가 먼저다.

1. §4까지 성공한 뒤 **수동 publish 전에** 기존 QR Origin에 대한 운영자 검증 접근을 준비한다. §3의 공개 차단을 그대로 두면 업로드 뒤 자동 smoke도 접근할 수 없다. 공개 경계의 허용 목록을 쓸 수 있으면 운영자와 해당 Actions 검증 실행만 필요한 모든 참가자 경로에 접근하도록 허용하고 일반 참가자는 계속 차단한다. 운영자 요청의 실제 `Origin`은 보존한다. Origin·CSRF·공유 Secret 검증을 우회하거나 worker 추가·개발 모드로 접근 문제를 해결하지 않는다.
2. 운영자 전용 허용 목록이 없으면 준비 중에는 계속 닫아 두고, 참가자가 없는 운영자 입회 검증 시간을 먼저 잡는다. 수동 publish 직전에 통제된 검증 창을 열어 업로드 후 자동 smoke가 실제 QR Origin을 조회할 수 있게 하고 §6까지 운영자가 진행한다. 검사 실패·검증 중단 시 즉시 다시 닫는다. 이 검증 창은 일반 참가자 입장 허가가 아니며, 참가자 입장은 모든 검사와 §6 QA 성공 후에만 허용한다.
3. 백엔드 커밋·마이그레이션·공유 Secret과 검증 접근을 맞춘 뒤 **Actions → Frontend → Run workflow → main → publish 체크**로 첫 배포한다. 두 OS의 테스트/빌드 이후 검증한 산출물·같은 커밋의 Functions를 업로드한다. 마지막 단계가 기존 QR Origin을 실제 조회한다. 업로드 성공만으로 완료 처리하지 않는다.
4. 저장소 루트에서도 아래 블록 전체를 실행하고 결과를 인수 기록에 남긴다. 어느 검사든 실패하면 공개 참가자 진입을 허용하지 않고, 원인을 해결한 뒤 검사와 QA를 다시 진행한다.

```bash
(
set -e
node infra/pages/smoke.mjs --origin=https://one-click-lcf.pages.dev --json
node infra/pages/smoke.mjs --origin=https://one-click-lcf.pages.dev --json --require-ready
)
```

홈페이지의 앱 마운트 `#root`와 외부 모듈 진입 스크립트, availability의 HTTP 200/JSON/no-store, 다른 Origin 거부, 미허용 메서드·API 경로 거부, WebSocket이 아닌 화면 요청 거부를 검사한다. 홈페이지 검사는 정적 진입 표식만 확인하며 JS 자산 로딩이나 앱 렌더링 성공을 증명하지 않는다. GET/OPTIONS만 사용하고 쿠키·세션·사용권·VM을 만들지 않는다. 리다이렉트를 따라가지 않고 응답 원문을 출력하지 않는다. 요청당 10초, 최대 3회다.

기본 검사는 `ACTIVE`/`RESETTING`/`ERROR`, 또는 `READY / available:false`여도 **라우팅 확인**으로 통과할 수 있다. 참가자 입장 준비는 `--require-ready`가 `READY / available:true`일 때만 통과한다. 어느 검사도 실제 WSS 화면·탭 교체·복원을 증명하지 않는다.

5. Pages Production 커밋을 Actions SHA와 대조한다. 기존 QR을 휴대폰으로 스캔하고 §6 실제 QR/WSS·#16 QA·#26 격리 검증을 모두 마친 뒤에만 일반 참가자 진입을 허용하고 `PAGES_DEPLOY_ENABLED=true`로 전환한다.

## 6. 실기 검증과 완료 조건

- [인수 기록 양식](verification/issue-15/acceptance-template.md)에 담당자·확인 시각·백엔드/Pages SHA·migration head·증빙 링크를 기록한다. 기존 QR의 HTTPS 페이지와 실제 WSS 화면·조작을 확인한다.
- 직접 Funnel의 `/api/availability`는 Secret 없이 403, Pages의 availability는 200 및 `READY / available:true`여야 한다. 인증된 운영자 경로의 백엔드 `/api/ready` 200(DB 준비)과 복원 후 게스트 앱 준비 서비스의 HTTP 200 / `{"ready":true}`도 각각 확인한다. 두 준비 검사를 혼동하지 않는다.
- 같은 참가자 탭 **A → B → A**: 교체된 탭만 `4001 / DESKTOP_REPLACED`로 멈추고 수동 복귀하며 자동으로 제어권을 반복 교환하지 않는다.
- 새로고침·일반 끊김 유예 내 복귀: 동일 사용권과 `expires_at` 유지. 열린 화면의 heartbeat 중단도 기한 내 회수된다.
- 종료/만료: WebSocket·VNC TCP 정리 후 초기화, 성공 전 배정 금지, 실패 시 ERROR 유지와 운영 복구.
- FastAPI/에이전트 재시작: 초기화 완료 전 배정 차단. 이전 참가자 데이터가 다음 체험에 남지 않는다.
- `clean` 스냅샷 복원 후 게스트 Windows의 시스템 `ONECLICK_PUBLIC_ORIGIN`이 QR과 같은 HTTPS Origin인지, 해당 설정으로 재실행한 EXE인지 확인한다. [시나리오 운영자 설정](../scenarios/oneclick/README.md#운영자-설정)을 따른다.
- #11·#14의 완료된 구현을 바탕으로, #12 PR #39와 프론트 수정의 검토·병합 결과를 확인해 #10/#11/#12/#14 단일 흐름을 검증한다. 인증된 운영자 테스트 회차에서 연결 코드 발급·claim·최종 제출과 서버 확정 결과를 검증한다. 이 작업은 쓰기를 수반하므로 §5의 읽기 전용 smoke에는 추가하지 않는다. 이슈 종료나 코드 병합만으로 현장 인수가 완료되지는 않는다.
- 공개 참가자 접속 전 #26 격리와 외부 공인망에서 VNC·relay·관리 에이전트·게스트 준비 서비스 직접 접근 거부를 확인하고, 이어 #16 연속 3회 체험·실패 복구 QA를 수행한다. 이전 참가자 데이터의 부재는 결과만 기록하며 실제 입력 원문·개인정보를 로그·스크린샷·인수 증빙에 저장하지 않는다.
- 정상 Pages 배포로의 롤백 및 백엔드 복구 절차·기준 커밋·담당자를 확인한다. 미실시·실패 항목이 있으면 #15를 닫거나 자동 배포를 활성화하지 않는다.

## 7. 일상 운영과 장애 복구

| 작업 | 방법 / 확인 결과 |
| --- | --- |
| 시작 | Windows relay·에이전트 준비 → `systemctl start one-click-backend` → 자체 복원 성공 → 공개 경로 검사 |
| 중지 | 새 참가자 차단 → 진행 체험 정상 종료·복원 → `systemctl stop one-click-backend` → 프로세스/포트 종료 확인 → 필요한 호스트 작업만 중지 |
| 상태·로그 | `systemctl status one-click-backend --no-pager`, `journalctl -u one-click-backend --since '10 min ago' --no-pager`; 공개 전 비밀값·참가자 정보 검토 |
| 초기화 ERROR | VM/준비 서비스/에이전트/연결 잔류 원인 해결 → 동일 DB·계정에서 `uv run --locked --no-dev python -m app.lifecycle_cli retry-reset` → 새 작업 성공 확인 |
| 반복 서비스 실패 | 사전 점검·DB 버전·권한부터 수정. 해결 후 `systemctl reset-failed one-click-backend`와 시작. 잠금 파일을 삭제해 병행 실행하지 않음 |
| HTTPS 오류 | Pages/Funnel 인증서·DNS·Tailscale 상태 확인. 관리형 HTTPS이므로 별도 certbot 갱신 작업을 추가하지 않음. 만료/검증 오류를 우회하지 않음 |

Pages 롤백: `PAGES_DEPLOY_ENABLED=false` → **진행 중·대기 중인 배포 취소와 종료 확인** → 기존 정상 Production 배포로 rollback → 제공 커밋·공개 경로 재검사. 변수만 끄면 이미 시작한 배포가 롤백을 다시 덮을 수 있다.

백엔드 롤백은 공개 접속 차단·서비스 정지 후 별도로 판단한다. 현재 DB와 호환되는 수정 배포를 우선하고 답안 DB에 무조건 `alembic downgrade`를 실행하지 않는다. 백업 복구 시 이후 생성 데이터 손실을 확인하고 코드·백엔드 DB·에이전트 저널·VM 상태를 일관되게 복구한다. 기록 복구만으로 READY로 바꾸지 않고 검증된 초기화를 다시 완료한다.
