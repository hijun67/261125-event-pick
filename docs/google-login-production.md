# 구글 로그인 운영 반영 기록 (2026-12-11)

`https://event.cones.info`(Cloudflare Pages `event-pick`)에 구글 로그인을 켠 설정과 검증 결과입니다. 비밀값은 이 문서에 적지 않습니다.

## 1. 코드

- `functions/api/auth/google.js` · `functions/api/auth/callback/google.js` → `server/oauth.mjs`
- 콜백 주소는 **요청 호스트 기준으로 동적 생성**됩니다(`callbackUri()`), 즉 `GOOGLE_REDIRECT_URI`를 넣지 않았습니다.
  - `https://event.cones.info/api/auth/callback/google`
  - `https://event-pick.pages.dev/api/auth/callback/google`
- 고정 주소를 쓰고 싶을 때만 `GOOGLE_REDIRECT_URI`를 넣습니다(넣으면 두 도메인 중 한 곳만 동작).

## 2. Google Cloud (`hijun671@gmail.com`, 프로젝트 `eventpick-oauth-test` / EventPick OAuth Test)

OAuth 클라이언트 `EventPick OAuth Test Web`
- 클라이언트 ID: `518610386635-2a3vaukeahij5vv4nuij2gtiagujo6h9.apps.googleusercontent.com`
- 승인된 JavaScript 원본
  - `https://eventpick-oauth-test.pages.dev` (테스트 사이트)
  - `https://event.cones.info` (운영)
  - `https://event-pick.pages.dev` (운영 기본 도메인)
- 승인된 리디렉션 URI
  - `https://eventpick-oauth-test.pages.dev/api/auth/callback/google`
  - `https://event.cones.info/api/auth/callback/google`
  - `https://event-pick.pages.dev/api/auth/callback/google`

OAuth 동의 화면(브랜딩) — 게시 상태 **프로덕션 단계**, 사용자 유형 외부
- 앱 이름 `이벤트픽` (처음엔 `EventPick OAuth Test`였고 동의 화면 노출을 위해 변경)
- 홈페이지 `https://event.cones.info` · 개인정보처리방침 `https://event.cones.info/privacy` · 서비스약관 `https://event.cones.info/terms`
- 범위는 `openid email profile`(비민감)만 사용 → 추가 검수 없이 게시됨. 테스트 사용자 제한 없음.

## 3. Cloudflare Pages `event-pick` 프로덕션 환경변수

| 이름 | 종류 | 비고 |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | secret_text | 위 클라이언트 ID |
| `GOOGLE_CLIENT_SECRET` | secret_text | 볼트 `GOOGLE_OAUTH_TEST_SECRET` 값 |

기존 값은 그대로: `AUTH_SECRET`, `ADMIN_EMAILS`(hijun67@gmail.com), `KAKAO_CLIENT_ID`, `KAKAO_CLIENT_SECRET`, KV `EVENTPICK_KV`(`66e3724387ae4bbfb37acbdd646c2b4d`).
네이버는 보류라 `NAVER_*` 없음. 2026-12-11 밤 사용자 지시(`"네이버는 떼버려"`)로 `네이버로 시작하기` 버튼을 내 응모함·관리자 화면에서 제거했습니다(서버 라우트 `/api/auth/naver`는 그대로).

환경변수를 바꾼 뒤 재배포가 필요해 `wrangler pages deploy public --project-name event-pick --branch main`으로 배포했습니다(배포 `63b731a8.event-pick.pages.dev`, 2026-12-11 21:26 KST 무렵).

## 4. 검증 (2026-12-11 21:26~21:28 KST)

- `GET /api/auth/providers` → `{"google":true,"naver":false,"kakao":true}` (운영·`event-pick.pages.dev` 모두)
- `GET /api/auth/google` 302 → `redirect_uri`가 각 호스트의 콜백으로 생성됨(도메인별 확인)
- 실제 구글 계정(`hijun671@gmail.com`) 로그인 → `/mybox` "hanil jun님의 응모함"(아이디 `s_google_13ba4562699133fb`, 0건) → 로그아웃
- 기존 `hijun67` 아이디·비밀번호 로그인 → `/mybox` **19건(전체 19 · 발표대기 17 · 당첨 1 · 미당첨 1)** 그대로 → 로그아웃
- `/`·`/privacy`·`/terms`·`/ads.txt`·`/robots.txt`·`/sitemap.xml` 모두 200, `/api/partner/news` `pn=661` 카드 정상, 비로그인 `/api/submissions` 401
- 캡처: `evidence/google-login-prod-1211/`

## 5. 남은 것

- 네이버 로그인: 네이버 개발자센터가 원격 브라우저 로그인을 차단해 보류. 사용자가 PC/휴대폰에서 앱을 만들고 Client ID·Secret을 넘기면 이어서 등록·테스트.
- 운영 프로젝트 `event-pick`에 인스팅트가 만든 미리보기 배포(branch `oauth-test`, 운영 KV 바인딩)가 남아 있음 — 모든 요청 503으로 막혀 있으나 정리 대상(삭제 여부는 사용자 결정).
- 테스트 사이트 `eventpick-oauth-test.pages.dev`와 테스트 KV, 위 구글 클라이언트는 그대로 둠(구글 로그인 문의·재검증용).
