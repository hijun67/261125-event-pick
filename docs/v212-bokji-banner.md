# v2.12 — 🏛️ 복지픽 홍보 배너 (2026-12-12)

사용자 지시: `"이벤트픽에 복지픽 광고 배너추가"`

## 무엇을 넣었나

| 항목 | 값 |
| --- | --- |
| 위치 | 목록 화면 검색·필터 바로 아래, `#list` 이벤트 목록 시작 직전 (`src/index.html`) |
| 링크 | `https://bokji-pick.pages.dev` · `target="_blank"` · `rel="noopener"` (카드 전체가 링크) |
| 마크업 | `<a class="bk-banner" id="bokji-banner" data-bokji-banner>` — 스크립트 없이 정적 HTML |
| 아이콘 | 🏛️ (`aria-hidden`), 접근성용 `sr-only` "새 창에서 열립니다" |
| 문구 | `함께 보면 좋은 곳 · 복지픽` / `놓친 정부지원금·복지혜택, 한 번에 찾기` / `보건복지부·온통청년·기업마당 공식 자료 592건을 나이·지역·소득 조건으로 골라 보는 정보 사이트입니다.` / `공식 지원금 592건 · 로그인 없이 조회` / `복지픽 바로가기 →` |
| 디자인 | 종이색 배경 위 코랄 왼쪽 레일 + 코랄 그라데이션 + 오른쪽 금빛 글로우, `var(--accent)` 버튼. 다크 테마 별도 색, 760px 이하 2단(아이콘·문구 위 / 카운트·버튼 아래) |
| 건드리지 않은 것 | 뉴스픽 파트너스 카드(`pn=661`), 애드센스 슬롯, 검색·필터 접힘, 무료 추첨 필터, 1시간 세션, 구글·카카오 로그인, `/mybox`(19건)·`/admin` |

`592건`은 복지픽 라이브(`https://bokji-pick.pages.dev`)의 2026-12-11 수집 기준 수록 수입니다. 복지픽 수록 수가 바뀌면 이 배너 문구도 같이 고쳐야 합니다(빌드 시 주입하는 값이 아니라 정적 문구).

## 테스트

`npm test` — **626개 통과, 0개 실패** (배너 관련 9개 추가)

- 마크업·주소·`target`/`rel`·문구·아이콘·새 창 안내
- 목록(`#list`) 바로 위·필터 아래 배치, 푸터보다 앞
- `.bk-banner`·`.bk-btn` CSS, 다크 테마 셀렉터, 760px 이하 grid-template-areas
- `app.js`가 배너를 건드리지 않음(정적)
- 기존 요소(무료 필터·접힌 필터·애드센스·파트너스 `pn=661`) 유지

함께 손본 오래된 테스트 2곳: 재빌드 뒤 상세 페이지를 `data[0]`(마감된 항목일 수 있음) 대신 `rebuilt.events[0]`으로 읽도록 바꿨고(2026-12-12에 `musinsa-ten-million-points-2026`이 12-11 마감으로 빠져 실패했음), README에 남아 있던 개인 메일 주소를 지웠다(README 검사 규칙 위반). `data/events.json`의 마감 지난 4건을 정리해 209건 → 205건(빌드가 이미 제외하던 항목).

## 배포

| 항목 | 값 |
| --- | --- |
| 커밋 | `a327ab3` (GitHub `hijun67/261125-event-pick` `main`) |
| 배포 | `wrangler pages deploy public --project-name=event-pick --branch main` → <https://354f32ef.event-pick.pages.dev> |
| 토큰 | 대시보드에서 임시 `Cloudflare Pages: Edit` 토큰 1개 발급 → 배포 후 **삭제**, `GET /client/v4/user/tokens/verify` **401** 확인. `Instinct SNS autopost deploy`·`Instinct Workers deploy` 2개는 그대로 |

## 라이브 검증 (2026-12-12 01:12 KST)

- `https://event.cones.info/` · `https://event-pick.pages.dev/` · 배포 주소 모두 같은 빌드(자산 `?v=6ce99c8757`) 응답, 배너 노출.
- 데스크톱 1440×900 / 모바일 390×844: 필터 아래·이벤트 카드 위에서 잘리지 않고 보임.
- 배너 클릭 → 새 탭으로 `https://bokji-pick.pages.dev/` 열림(복지픽 첫 화면 `공식 자료 592건` 확인).
- 기존 유지: 이벤트 205건 목록·추천 이슈(제휴) 카드·검색 필터 접힘·뉴스레터 폼 정상.

스크린샷: `evidence/v212-bokji-banner-2026-12-12/`
`ep-bokji-live-desktop-1440.png`, `ep-bokji-live-mobile-390.png`, `ep-bokji-banner-desktop-1440.png`, `ep-bokji-banner-mobile-390.png`
