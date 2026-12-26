# One Click

QR로 접속해 실제 VM 화면을 조작하며 보안 위협과 대응 방법을 배우는 체험 게임입니다.

현재 React와 Vite로 만든 **체험 시작 화면**을 PC와 모바일에서 확인할 수 있습니다. 한국어와 영어를 전환할 수 있으며, 실제 세션 시작과 VM 화면 연결은 준비 중입니다.

## MVP 범위

- QR로 접속해 하나의 사고 대응 미션을 시작합니다.
- 브리핑 → 의심 징후 조사 → 입력 유출 발견 → 파일 잠금 위기 → 대응·복구 → 결과로 이어집니다.
- 체험 VM **1대**, 동시 체험자 **1명**. 다른 참가자는 사용 중 안내를 확인합니다.
- 체험 종료 또는 제한 시간 만료 후 VM을 초기 스냅샷으로 복원합니다.
- 랜섬웨어 체험은 가짜 파일과 잠금 상태를 사용하는 시뮬레이션으로 구성합니다.
- 키로거 체험은 체험 앱의 지정 입력창과 예시 문자열만 사용합니다.
- 사용자 기기와 실제 개인 파일, 실제 비밀번호는 체험 대상에 포함하지 않습니다.

VMware 사용과 단일 체험 방식은 결정된 범위입니다. 아래 기술 스택과 Workstation Pro 사용은 구현을 위한 제안이며, 제품 종류·버전과 팀별 개발 환경을 먼저 확인합니다.

## 제안 기술 스택

| 영역 | 기술 | 역할 |
| --- | --- | --- |
| 프론트엔드 | React + Vite + noVNC | 게임 UI, VM 화면과 입력 |
| 백엔드 | Python + FastAPI + SQLite | 익명 참가자 세션, VM 사용권, 결과 |
| 웹 진입점 | Nginx + HTTPS | 웹/API/WebSocket 라우팅과 화면 접속 인증 |
| 화면 중계 | websockify | WebSocket ↔ VNC 변환 |
| VM | VMware Workstation Pro 가정 | 체험 데스크톱과 초기 스냅샷 |
| 호스트 관리 | Python 에이전트 + vmrun | 고정된 VM의 상태 조회와 초기화 |
| 서버 ↔ 호스트 | Tailscale 제안 | 사설 연결과 포트별 접근 제어 |

## 연결 구조

```mermaid
flowchart LR
    U[브라우저 · React/noVNC] <-->|HTTPS / WSS| N[Nginx]
    N -->|API| B[FastAPI]
    B <--> D[(SQLite)]
    N <-->|인증된 화면 연결| W[websockify]
    W <-->|사설망 VNC| V[VMware 호스트의 VNC]
    V <--> M[체험 VM 1대]
    B -->|인증된 관리 요청| A[호스트 에이전트]
    A --> R[vmrun]
    R --> M
```

화면 연결 대상은 VMware를 실행하는 **호스트 PC의 VNC 포트**입니다. VM 초기화 명령은 호스트 에이전트가 실행합니다. 세부 조건은 [구조 설계](docs/architecture.md)를 확인하세요.

## 팀원이 처음 할 일

1. 저장소를 복제합니다.

   ```bash
   git clone https://github.com/taehyeon-git/one-click.git
   cd one-click
   ```

2. [팀 역할과 작업 목록](docs/team-plan.md)에서 본인의 담당 이슈와 선행 작업을 확인합니다.
3. [협업 규칙](CONTRIBUTING.md)을 읽고, 담당 이슈의 작업 브랜치를 생성합니다.
4. [API 초안](docs/api.md)을 기준으로 프론트엔드와 백엔드의 연결 규격을 맞춥니다.
5. 프론트엔드는 [설치 및 실행 안내](frontend/README.md#로컬-실행)에 따라 실행합니다. 다른 앱을 처음 구성할 때는 담당 폴더에 실행 방법과 의존성 잠금 파일을 추가합니다.

저장소 루트에서 다음 명령을 실행한 뒤 [로컬 시작 화면](http://127.0.0.1:5173/)을 엽니다.

```bash
cd frontend
npm ci
npm run dev
```

시작 화면과 언어 전환은 API 서버나 VM 없이 확인할 수 있습니다.

API 서버와 Docker Compose 실행 명령은 아직 제공하지 않습니다. `.env.example`은 설정 이름을 맞추기 위한 초안이며 실제 로더는 미구현입니다.

## 폴더

```text
one-click/
├── frontend/         # 게임 화면과 noVNC 연결
├── backend/          # 세션·사용권·결과 API
├── vm-agent/         # VMware 호스트의 관리 에이전트
├── infra/            # Nginx·사설망·배포 구성
├── scenarios/        # 체험 시나리오와 가짜 데이터 규칙
├── docs/             # 구조, API, 팀 작업, 시연 체크리스트
├── .github/          # 이슈·PR 템플릿
├── .env.example      # 설정 항목 예시
└── CONTRIBUTING.md   # 협업 규칙
```

## 개발 순서

1. [M1](https://github.com/taehyeon-git/one-click/milestone/1): 개발 환경과 브라우저의 VM 화면 연결을 준비합니다.
2. [M2](https://github.com/taehyeon-git/one-click/milestone/2): 단일 사용권, 재접속, 종료와 자동 복원을 구현합니다.
3. [M3](https://github.com/taehyeon-git/one-click/milestone/3): 두 위협 체험을 하나의 사건과 결과 화면으로 연결합니다. M2와 병행합니다.
4. [M4](https://github.com/taehyeon-git/one-click/milestone/4): HTTPS·QR로 배포하고 [시연 체크리스트](docs/demo-checklist.md)를 검증합니다.

등록된 [17개 작업 이슈](https://github.com/taehyeon-git/one-click/issues)에서 범위, 완료 기준과 선행 작업을 확인할 수 있습니다. 마감일은 아직 지정하지 않았습니다.

## 문서

- [구조 설계와 세션 수명](docs/architecture.md)
- [API 계약 초안](docs/api.md)
- [4인 역할 분담과 작업 목록](docs/team-plan.md)
- [체험 시나리오](scenarios/README.md)
- [시연 전 확인 사항](docs/demo-checklist.md)
- [기여와 PR 규칙](CONTRIBUTING.md)
