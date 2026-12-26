# ONECLICK 프론트엔드

ONECLICK의 보안 체험을 소개하는 웹 화면입니다. React와 Vite를 사용하며 디자인과 프론트엔드는 @HuminKang이 담당합니다. [관련 이슈](https://github.com/taehyeon-git/one-click/issues/2)

## 시작 화면

체험 소개, 모의 상황 안내, 시작 버튼과 세 단계의 진행 방식을 한 화면에서 볼 수 있습니다. 어두운 배경과 Noto Sans KR 글꼴을 사용하며, PC와 모바일 화면 너비에 맞춰 배치가 바뀝니다.

헤더에서 영어와 한국어를 선택할 수 있습니다. 언어 메뉴는 키보드로도 조작할 수 있고, 선택한 언어는 브라우저에 저장됩니다. 기본 언어는 영어입니다.

## 로컬 실행

Node.js 20.19 이상(20.x) 또는 22.12 이상과 npm이 필요합니다. 저장소 루트에서 아래 명령을 실행하면 `package-lock.json`에 맞춰 패키지를 설치하고 개발 서버를 엽니다.

```bash
cd frontend
npm ci
npm run dev
```

[로컬 시작 화면](http://127.0.0.1:5173/)에서 확인할 수 있습니다.

## 빌드 및 미리보기

`frontend/` 폴더에서 실행합니다.

```bash
npm run build
npm run preview
```

빌드 결과는 `frontend/dist/`에 생성됩니다. [빌드 미리보기](http://127.0.0.1:4173/)

## CI

`frontend/` 또는 [프론트엔드 워크플로](../.github/workflows/frontend.yml)가 바뀐 PR과 `main` 푸시에서 GitHub Actions가 실행됩니다. Ubuntu와 Windows에서 각각 Node.js 26으로 `npm ci`와 `npm run build`를 실행해 설치와 빌드를 검증합니다.

## 폴더 구조

- [`src/shared/home/`](src/shared/home/) — 공통 시작 화면과 스타일
- [`src/shared/LanguageSwitcher.jsx`](src/shared/LanguageSwitcher.jsx), [`src/shared/translations.js`](src/shared/translations.js) — 언어 선택과 번역
- [`src/pc/home/`](src/pc/home/), [`src/mobile/home/`](src/mobile/home/) — 화면 너비별 시작 화면 스타일. 모바일 스타일은 767px 이하에서 적용됩니다.
