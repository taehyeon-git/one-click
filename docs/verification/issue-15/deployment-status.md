# #15 배포 준비·실서버 확인 기록

## 2027-01-01 UTC 후속 확인

아래 기존 2026-12-31 기록은 당시 관찰로 보존한다. 이번 작업의 기준 main은 `0c168b128847cbc64d1c10df23d5552872db0a0c`(#38·#21·#22·#40 병합 포함)이며, 이것이 실제 Pages나 백엔드에 배포됐다는 의미는 아니다.

| 항목 | 이번 확인 결과 |
| --- | --- |
| GitHub 배포 환경 | `pages-production`의 허용 정책은 Branch `main` 하나 |
| Repository variables | `PAGES_DEPLOY_ENABLED=false`, `VITE_INPUT_RECORDING_ENABLED=true` 유지 |
| 배포 Secret | Environment/Repository Secret **이름 목록** 모두 비어 있음. 값 조회·등록 없음 |
| 공개 경로 | 2027-01-01 16:04:16 UTC: 홈페이지 200, 차단 경로 403/405/404/400 통과. availability는 3회 후 **HTTP 502** 실패 |
| 서버/Cloudflare 내부 | 운영 접속 정보가 없어 서버 커밋·DB·Funnel·Pages Production 설정 미확인. 502의 발생 위치와 원인 미확정 |
| 게임 통합 | 공개 경로 점검 시 #11·#14 종료, #39는 리뷰 중이었음. 이후 16:06 UTC에 #39가 main `f6c79325d4a638316823177fb095563860db21fa`로 병합되어 후속 PR 브랜치에도 반영. 운영 배포 여부는 별도 확인 필요 |

공개 경로의 [정규화된 JSON 결과](2027-01-01-public-readiness.json)를 보관한다. 검사 소스는 이번 #15 후속 PR의 `infra/pages/smoke.mjs`이며 GET/OPTIONS만 사용했다. 응답 원문·쿠키·Secret·참가자 데이터·운영 서버 주소는 포함하지 않는다. 이 실패는 로컬 모의 테스트 실패와 구분하며, 운영 경로가 준비되지 않았다는 증거다.

이번 PR은 **Pages Readiness 수동 점검과 증빙 보관**을 추가한다. 자동 배포 활성화, Frontend publish, 서버·DB·VM 변경은 하지 않았다. 팀원 리뷰와 병합 후 Actions에서 실행할 수 있고, 병합 전에는 CLI로 같은 점검을 실행할 수 있다. 성공하더라도 실제 WSS·복원·배포 SHA 확인을 대신하지 않는다.

다음 작업과 담당은 [운영 절차](../../deployment-runbook.md), 결과 제출 양식은 [인수 검증 기록](acceptance-template.md)을 따른다. #15는 gyun의 서버 준비와 공동 실기 증빙까지 열어 둔다.

## 2026-12-31 UTC 기록

확인 시점: 2026-12-31 UTC. 코드 기준: main `016e59b`(#35·#36 병합 후). 아래는 설정 조회와 읽기 전용 HTTP 검사 결과이며 실제 VM 배포 완료 기록이 아니다.

## 확인 및 처리한 항목

| 항목 | 관찰 / 처리 결과 |
| --- | --- |
| GitHub `pages-production` | 기존에 없어 생성. Branch `main` 1개, Tag 0개만 허용. UI 저장 후 GitHub API로 재확인 |
| `PAGES_DEPLOY_ENABLED` | Repository variable `false`; 자동 배포 비활성. 수동 publish는 별도 실행 가능하므로 아직 실행하지 않음 |
| `VITE_INPUT_RECORDING_ENABLED` | Repository variable `true`; 작업 전 미설정 기본값과 같은 동의 화면 유지. 실제 기록 프로그램 실행 여부를 바꾸는 변수가 아님 |
| GitHub 배포 Secret | Environment/Repository 모두 이름 목록이 비어 있음. 필수 3개 아직 미등록. Secret 값은 조회하지 않음 |
| 기존 Frontend Actions | [52776374264](https://github.com/taehyeon-git/one-click/actions/runs/52776374264): `039e889`에서 Windows/Ubuntu 검증 성공, **Deploy Cloudflare Pages는 skipped**. 실제 운영 배포의 증거로 간주하지 않음 |
| Cloudflare 계정 설정 | 브라우저는 로그인 화면. 실제 프로젝트 소유자·Production branch·자동 배포·런타임 binding·배포 커밋 미확인 |
| 실제 VMware | 사용자 확인: iamgyun 서버. 이 작업 환경에서 서버 접속 정보와 운영 프로세스·DB·VM 설정은 확인되지 않음 |

현재 GitHub 설정: [배포 환경](https://github.com/taehyeon-git/one-click/settings/environments), [Repository variables](https://github.com/taehyeon-git/one-click/settings/variables/actions).

## 기존 QR 주소의 읽기 전용 검사

대상: `https://one-click-lcf.pages.dev`. 동일 스크립트에서 요청당 10초·최대 3회. 쿠키·인증·참가자 세션·사용권을 만들지 않았다.

| 요청 | 결과 |
| --- | --- |
| `GET /` | PASS HTTP 200 HTML |
| `GET /api/availability` | **FAIL 요청 시간 초과** |
| 다른 Origin의 availability GET | PASS 403 `ORIGIN_FORBIDDEN` |
| `OPTIONS /api/availability` | PASS 405 `METHOD_NOT_ALLOWED`, Allow GET |
| 미허용 API 경로 GET | PASS 404 `NOT_FOUND` |
| 일반 `GET /ws/desktop` | PASS 400 `WEBSOCKET_REQUIRED` |

홈페이지와 Pages 내부 차단 경로는 응답하지만 upstream이 필요한 availability는 응답을 받지 못했다. **FastAPI/Funnel/Pages upstream 설정 확인이 우선**이다. 이 결과만으로 원인 서버나 특정 설정 오류를 확정할 수 없고, 실제 WSS 연결·준비 상태·배포 커밋도 미확인이다. 이전 단일 PowerShell 요청 역시 20초 시간 초과였다.

## 다음 실행 순서

1. **프로젝트 소유자:** Cloudflare 로그인 후 기존 프로젝트를 확인한다. 자동 Production 배포 off, Preview None, Production branch main, Production 런타임 `UPSTREAM_ORIGIN`과 `ORIGIN_SHARED_SECRET` 일치를 확인한다.
2. **taehyeon-git:** `pages-production`의 Environment secrets에 `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_PROJECT_NAME`, `CLOUDFLARE_API_TOKEN`을 직접 등록한다. 실제 값은 채팅/PR/이슈에 남기지 않는다.
3. **iamgyun + taehyeon-git:** 실제 FastAPI 호스트/서비스와 Funnel 대상을 확인해 availability 시간 초과 원인을 해결한다. [운영 절차](../../deployment-runbook.md)에 따라 정지·백업·검토된 커밋 반영·마이그레이션·사전 점검을 진행한다.
4. **iamgyun + harold820:** 고정 VM·게스트 준비 서비스·relay·호스트 에이전트·스냅샷과 사설 접근을 확인한다. 준비된 서버 시작 후 자체 복원 성공을 확인한다.
5. **taehyeon-git:** main의 Frontend 워크플로를 `publish=true`로 수동 실행하고 배포 SHA와 공개 경로 검사 결과를 기록한다. 준비 확인 전에는 실행하지 않는다.
6. **전체:** #14 통합 후 A → B → A, heartbeat/만료, 초기화 실패·재시작을 실서버에서 확인한다. 공개 전 #26, 연속 체험 #16 증빙과 연결한다. 그 뒤 #15 종료를 판단한다.

## 아직 수행하지 않은 검증

- [ ] iamgyun 서버의 FastAPI 커밋·DB head·현재 실행 계정·프로세스 수 확인.
- [ ] 운영 서버에서 `app.deploy_check`, 적용한 Nginx의 `nginx -t`, systemd unit의 `systemd-analyze verify` 통과.
- [ ] Funnel 직접 접속은 Secret 없이 403, 공개 QR availability는 200.
- [ ] Pages 운영 SHA와 수동 Actions SHA 일치.
- [ ] 실제 HTTPS/WSS·4001 탭 교체·동일 만료 시각 재접속.
- [ ] 종료/만료/서비스 재시작 후 복원 완료 전 배정 차단.
- [ ] #10/#11/#12/#14 통합·#26 격리·#16 연속 체험 검증 연결.

이 준비 작업은 운영 서버의 프로세스·DB·Funnel·VM을 변경하지 않았고 Pages를 배포하지 않았다. #15는 실서버 검증 전까지 열어 둔다.
