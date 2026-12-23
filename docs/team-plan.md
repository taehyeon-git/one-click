# 팀 역할과 작업 목록

## 확정된 역할

| 팀원 | 주 역할 | 추가 역할 |
| --- | --- | --- |
| [HUMIN KANG · @HuminKang](https://github.com/HuminKang) | 디자인·프론트엔드 | 모바일 사용성·발표 흐름 |
| [HeeDong Cho · @harold820](https://github.com/harold820) | 시뮬레이션 구현 | 백엔드 보조 |
| [@iamgyun](https://github.com/iamgyun) | 시뮬레이션 구현 | 백엔드 보조 |
| [@taehyeon-git](https://github.com/taehyeon-git) | 백엔드 주 담당 | 서버 배포·전체 API 통합 |

충돌을 줄이기 위한 초기 세부 분담은 harold820=입력 유출 체험·호스트 에이전트, iamgyun=파일 잠금/복구 체험·VM 준비·결과 API 보조입니다. 두 사람은 통합 스토리와 전체 게임 연결을 함께 작업합니다. 각 이슈에는 주 담당과 보조를 구분했습니다.

GitHub 초대 수락 전에는 실제 assignee를 지정하지 못할 수 있습니다. 이 경우 본문의 예정 담당자를 유지하고 수락 후 assignee를 연결합니다. 실제 할당 상태는 GitHub 이슈를 기준으로 확인합니다.

## M1 · 개발 환경과 VM 화면 연결

| 이슈 | 주 담당 | 보조 |
| --- | --- | --- |
| [#1 API 개발 환경과 공통 계약](https://github.com/taehyeon-git/one-click/issues/1) | taehyeon-git | — |
| [#2 프론트엔드와 디자인 기반](https://github.com/taehyeon-git/one-click/issues/2) | HuminKang | — |
| [#3 체험 VM·VNC·clean 스냅샷](https://github.com/taehyeon-git/one-click/issues/3) | iamgyun | — |
| [#4 브라우저와 VM 화면 연결](https://github.com/taehyeon-git/one-click/issues/4) | harold820 | HuminKang과 화면 인터페이스 협의 |

## M2 · 단일 세션과 VM 자동 초기화

| 이슈 | 주 담당 | 보조 |
| --- | --- | --- |
| [#5 인증·단일 사용권·화면 검증](https://github.com/taehyeon-git/one-click/issues/5) | taehyeon-git | — |
| [#6 호스트 에이전트와 초기화](https://github.com/taehyeon-git/one-click/issues/6) | harold820 | taehyeon-git과 API 협의 |
| [#7 종료·만료·재접속·복원 연결](https://github.com/taehyeon-git/one-click/issues/7) | taehyeon-git | iamgyun |
| [#8 세션 상태·타이머·재접속 UI](https://github.com/taehyeon-git/one-click/issues/8) | HuminKang | — |

## M3 · 하나의 사건으로 이어지는 게임

| 이슈 | 주 담당 | 보조 |
| --- | --- | --- |
| [#9 통합 스토리·단계·선택 계약](https://github.com/taehyeon-git/one-click/issues/9) | harold820 | iamgyun |
| [#10 지정 입력창의 유출 체험](https://github.com/taehyeon-git/one-click/issues/10) | harold820 | — |
| [#11 가짜 파일 잠금·대응·복구](https://github.com/taehyeon-git/one-click/issues/11) | iamgyun | — |
| [#12 브리핑·목표·피드백·결과 UI](https://github.com/taehyeon-git/one-click/issues/12) | HuminKang | — |
| [#13 결과 저장·설문 채점 API](https://github.com/taehyeon-git/one-click/issues/13) | taehyeon-git | iamgyun |
| [#14 단일 게임 흐름으로 통합](https://github.com/taehyeon-git/one-click/issues/14) | harold820 | iamgyun |

## M4 · 배포와 최종 시연

| 이슈 | 주 담당 | 보조 |
| --- | --- | --- |
| [#15 HTTPS·QR·WSS 배포](https://github.com/taehyeon-git/one-click/issues/15) | taehyeon-git | — |
| [#16 동시 접속·복구·연속 체험 QA](https://github.com/taehyeon-git/one-click/issues/16) | iamgyun | harold820 |
| [#17 모바일 사용성·발표 흐름](https://github.com/taehyeon-git/one-click/issues/17) | HuminKang | — |

## 바로 시작할 작업

- taehyeon-git: #1에서 백엔드 실행 환경과 공통 API 기준을 준비합니다.
- HuminKang: #2에서 웹 앱과 게임 화면의 디자인 기반을 준비합니다.
- iamgyun: #3에서 VM과 복원 기준 상태를 준비합니다.
- harold820: #9의 통합 미션 기획을 iamgyun과 먼저 시작하고, #2/#3 준비 후 #4 화면 연결로 이어갑니다.

#9는 M3의 산출물이지만 기획은 M1부터 병행합니다. M1 이후 M2와 M3를 병행하고, 통합이 끝나면 M4를 최종 검증합니다. 이슈의 선행 작업은 최종 통합 조건이며 목 데이터·문서·개별 모듈 준비는 먼저 진행할 수 있습니다.

## 남은 환경 결정

- [ ] VMware 제품·버전과 호스트/게스트 OS.
- [ ] 서버 위치, 공개 도메인, Node/Python 버전과 패키지 관리 방식.
- [ ] 체험 시간과 재접속 유예.
- [ ] 세부 스토리, 단계 계약과 결과 규칙.
- [ ] 최종 제출일과 마일스톤 마감일.

작업 범위·완료 기준·의존 관계는 각 이슈에서 관리합니다. 역할을 바꿀 때는 이슈의 주 담당/보조와 이 문서를 함께 갱신합니다.
