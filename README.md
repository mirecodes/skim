# Skim

논문 PDF를 넣으면 로컬 Claude가 요약하고, 요약만 GitHub Pages에 올리는 논문 갤러리.

## 준비 (한 번만)

```sh
brew install poppler      # PDF 글과 그림 추출
npm install
npm run doctor            # Node, poppler, Claude Code 로그인, 폴더 확인
```

## 로컬에서 쓰기

```sh
npm start                 # 빌드 후 http://127.0.0.1:4317 을 브라우저로 연다
```

서버가 켜져 있는 동안만 새 PDF를 찾고 분석한다. 끄는 것은 터미널에서 `Ctrl+C`.

## 논문 넣기

둘 중 아무거나:

- **폴더에 복사:** iCloud Drive `Active/Research/papers/pdfs/`
- **끌어다 놓기:** 앱 화면 아무 곳에 PDF를 놓거나 오른쪽 위 **Add paper**

새 PDF는 자동으로 분석된다. 한 번에 6개 이상이면 관리 → Queue에서 확인을 누른다.
이미 있는 PDF는 다시 분석하지 않고 기존 논문을 알려준다.

## 분석 요청

| 하고 싶은 것 | 방법 |
| --- | --- |
| 기존 논문 분석 | 관리 → Papers → 체크 → **Analyze**, 또는 읽기 화면의 **Analyze** |
| 진행 상황, 실패, 비용 | 관리 → Queue |
| 한국어 번역 | 관리 → Papers → 체크 → **Translate** |
| 검토가 필요한 요약 | Queue에서 `needs-review` 항목의 문제 목록 확인 후 다시 분석 |

분석은 Claude Code 로그인(구독)으로 돌고, API 키 과금은 쓰지 않는다. 모델과 effort는 관리 → Settings.

## GitHub Pages에 올리기

사이트: https://mirecodes.github.io/skim/ (설정은 끝나 있다. 저장소 `mirecodes/skim`, 그림 전부 공개)

논문을 추가하거나 요약한 뒤:

```sh
npm run publish:pages -- --yes --push            # 사이트 갱신 (gh-pages 브랜치를 새로 만들어 올린다)
git add -A && git commit -m "Update papers" && git push   # data/를 main에도 저장
```

`--yes --push` 없이 실행하면 무엇이 바뀌는지만 보여 준다. 앱에서는 관리 → Publish. 사이트 반영까지 1~2분 걸린다.

숨긴 논문, 휴지통, 검토가 필요한 요약, 메모, PDF, 읽기 상태는 올라가지 않는다. 하나라도 섞이면 발행이 멈춘다.

## 파일 위치

| 무엇 | 어디 | git |
| --- | --- | --- |
| PDF | iCloud `Active/Research/papers/pdfs/` | 아니오 |
| 요약, 메타데이터, 그림(WebP) | `data/papers/<id>/` | 예 |
| 메모, 설정, 휴지통 | `data/papers/<id>/notes.md`, `data/settings.json`, `data/trash/` | 아니오 |
| 명세, 프롬프트, seed | `docs/` | 아니오. `npm run backup:docs`로 iCloud `Active/codes/skim/`에 백업 |
| 내 폴더 경로 | `skim.local.json` | 아니오 |

`data/`는 저장소에 들어가므로, 저장소를 공개하면 `data/`의 요약과 그림도 공개된다.

## 명령

| 명령 | 하는 일 |
| --- | --- |
| `npm start` | 앱 실행 |
| `npm run dev` | 개발 모드 (화면 코드 수정 시 바로 반영) |
| `npm run doctor` | 환경 점검 |
| `npm run import:seed` | 기존 55편 가져오기 (이미 있으면 건너뜀) |
| `npm run publish:pages` | GitHub Pages 발행 |
| `npm run backup:docs` | `docs/` 백업 |
| `npm test`, `npm run test:e2e` | 테스트 |
