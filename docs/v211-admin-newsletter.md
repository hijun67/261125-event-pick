# v2.11 검증 기록 — 🛠️ 관리자 바로가기 · 📮 뉴스레터 발송 (2026-12-11)

- 커밋: `ee9b1bd` (main) · 배포: Cloudflare Pages `event-pick` → `https://230538ff.event-pick.pages.dev` (커스텀 도메인 `https://event.cones.info`)
- 테스트: `npm test` **617개 통과 / 0개 실패**
- 임시 배포 토큰: 대시보드에서 `Cloudflare Pages:Edit`(계정 1곳 한정) 1개만 발급 → 배포 직후 삭제 → `/client/v4/user/tokens/verify` **HTTP 401** 확인. Instinct 토큰 2개는 미접촉.

## 1. 상단 🛠️ 관리자 바로가기

| 확인 | 결과 |
| --- | --- |
| `/` 헤더(관리자 로그인) | `전한일` · `내 응모함` · **`🛠️ 관리자`** · `로그아웃` 표시 (`evidence/v211-2026-12-11/index-header-admin.png`) |
| `/mybox` 헤더(관리자 로그인) | 같은 버튼 표시 (`evidence/v211-2026-12-11/mybox-header-admin.png`) |
| 비로그인·일반 회원 | 마크업이 `data-auth-admin hidden`, `auth-header.js` 가 `user.role === 'admin'` 일 때만 `hidden` 해제 |
| 모바일(≤760px) | `.auth-admin-text` 숨김 → `🛠️` 아이콘만 |

## 2. /admin 📬 뉴스레터 탭

| 확인 | 결과 |
| --- | --- |
| 상태 배지 | **`발송 키 미등록`** (RESEND_API_KEY·NEWSLETTER_WEBHOOK_URL 둘 다 없음) + 붙일 변수 3종 안내 (`admin-newsletter-status.png`) |
| ⚡ 마감임박 자동 채우기 | 실제 데이터로 `[이벤트픽] 이번 주 마감 8건 · 무료 응모 5건` 제목·HTML·텍스트 생성, 미리보기 렌더 (`admin-newsletter-compose-preview.png`) |
| 테스트 주소 | 관리자 계정 이메일(`hijun67@gmail.com`) 자동 채움 |
| 🧪 테스트 발송(키 없음) | `발송 키가 아직 없습니다. Cloudflare Pages 환경변수에 RESEND_API_KEY 또는 NEWSLETTER_WEBHOOK_URL 을 넣으면 바로 켜집니다. 그전에는 미리보기·초안·이메일 목록 복사로 쓸 수 있습니다.` — 성공으로 속이지 않음 (`admin-newsletter-no-key-message.png`) |
| 발송 이력 | 비어 있으면 "아직 발송 이력이 없습니다." (키 없이 보낸 요청은 이력에 남지 않음) |
| 구독자 | 현재 0명 · CSV 내보내기 동작 |

## 3. API (라이브)

| 요청 | 결과 |
| --- | --- |
| `GET /api/admin/newsletter/status` (비로그인) | `401 {"error":"unauthorized"}` |
| `GET /api/admin/newsletter/logs` (비로그인) | `401` |
| 로그인 관리자 | `200` + `provider.ready=false`, `provider.setup[]`, `subscribers`, `testEmail` |

## 4. 발송 로직 (모의 Resend·웹훅으로 테스트)

- 키 없음 → `409 not_configured` (가짜 성공 없음, 이력 미기록)
- Resend: 단건 `/emails`, 다수 `/emails/batch`(100통 단위), `List-Unsubscribe` + 본문 푸터 해지 링크
- 해지 링크: `nl_xxx.<HMAC(AUTH_SECRET)>` 계산형 토큰 — 발송 후 `GET /api/newsletter/unsubscribe?token=…&format=json` 이 `state: active` 로 열림, KV 쓰기 없음
- 해지자 제외, 40명 단위 `remaining`/`nextOffset`, 1분 잠금(`nl:sending`)
- 서비스 오류 → `502 send_failed` + 원인, 실패도 `nl:log:*` 에 기록
- 이력에는 가린 주소·성공/실패 수만 (본문·원본 주소 미저장)

## 남은 일

- Resend `cones.info` 도메인 인증 + `RESEND_API_KEY` 등록 → 배지가 `발송 준비 완료 · Resend API` 로 바뀌면 실제 테스트 발송 검증.
  절차는 [`docs/newsletter-sending.md`](newsletter-sending.md).
- 실제 구독자가 0명이라 "전체 구독자 발송"은 구독 폼으로 주소가 쌓인 뒤 실제로 쓸 수 있음(키 없이도 화면·검증은 완료).
