# One Click

QR로 접속해 실제 VM 화면을 조작하며 보안 위협과 대응 방법을 배우는 체험 게임입니다.

현재는 **4인 팀의 개발 시작을 위한 설계 문서와 협업 구조**를 준비한 단계입니다. 실행 가능한 웹 앱, 원격 화면 연결, 세션 인증, VM 자동 초기화는 아직 구현되지 않았습니다.

## MVP 범위

- QR로 웹 페이지 접속 → 체험 시작 → VM 조작 → 결과 확인.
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

2. [팀 역할과 첫 작업](docs/team-plan.md)에서 담당 영역을 정합니다. 실명과 GitHub 계정은 아직 지정하지 않았습니다.
3. [협업 규칙](CONTRIBUTING.md)을 읽고, 이슈를 만든 뒤 작업 브랜치를 생성합니다.
4. [API 초안](docs/api.md)을 기준으로 프론트엔드와 백엔드의 연결 규격을 맞춥니다.
5. 담당 폴더에 앱을 초기화하면서 실행 명령과 의존성 잠금 파일을 추가합니다.

현재는 문서만 있으므로 `npm run dev`, API 서버 실행, Docker Compose 실행 명령은 아직 제공하지 않습니다. `.env.example`은 설정 이름을 맞추기 위한 초안이며 실제 로더는 미구현입니다.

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

1. 사설망에서 브라우저로 VM 화면을 보고 조작합니다.
2. 참가자 인증과 단일 사용권을 적용하고 두 번째 참가자의 접속을 차단합니다.
3. 체험 종료 시 기존 연결을 끊고 스냅샷 복원을 자동화합니다.
4. 시나리오·결과 화면을 연결하고 [시연 체크리스트](docs/demo-checklist.md)를 검증합니다.

## 문서

- [구조 설계와 세션 수명](docs/architecture.md)
- [API 계약 초안](docs/api.md)
- [4인 역할 분담과 작업 목록](docs/team-plan.md)
- [체험 시나리오](scenarios/README.md)
- [시연 전 확인 사항](docs/demo-checklist.md)
- [기여와 PR 규칙](CONTRIBUTING.md)
