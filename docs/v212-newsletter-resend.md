# v2.11.1 검증 기록 — 📮 Resend `admin@cones.info` 발신 연동 · 실제 뉴스레터 테스트 발송 (2026-12-11 밤)

- 배포: Cloudflare Pages `event-pick` → **`b8b8f254.event-pick.pages.dev`** (2026-12-11 14:01 UTC = 23:01 KST, `environment=production`, 커스텀 도메인 `https://event.cones.info`)
- 코드는 v2.11 그대로이고, **발송 수단(환경변수)만 처음으로 켠 배포**입니다.
- 테스트: `npm test`는 이번 변경(환경변수·시크릿)과 무관해 다시 돌리지 않았습니다(v2.11에서 617개 통과 기록 유지).

## 1. Resend 계정·도메인

| 항목 | 결과 |
| --- | --- |
| Resend 계정 | `hijun67@gmail.com` (Google 로그인) — 11-22에 만든 계정 그대로 |
| 도메인 `cones.info` | **Verified** (첫 인증 11-22, 리전 Tokyo `ap-northeast-1`) |
| DNS (조회 확인) | `resend._domainkey` TXT(DKIM), `send`·`rsend` CNAME → `*.forge.rmta.net`, `_dmarc` `p=none` |
| 기존 키 | `money-cube-newsletter`(Sending access) — 값은 다시 볼 수 없어 재사용 불가 |

### API 키

- `event-pick-newsletter-v2` — **Sending access**, 도메인 `cones.info`. 키 값은 **볼트 `RESEND_API_KEY_EVENTPICK`** 에만 있으며 화면·기록에 남기지 않았습니다.
- 발급 중 Resend가 `hijun67@gmail.com` 인증 코드를 요구해, 사용자가 문자 카드로 6자리 코드를 전달해 주었습니다. (인증 후에는 추가 코드 없이 키를 만들 수 있었습니다.)
- 처음 만든 `event-pick-newsletter` 키는 값이 화면에 한 번 노출되어 **삭제·폐기**하고 v2로 교체했습니다. 현재 Resend 키 목록에는 `money-cube-newsletter`, `event-pick-newsletter-v2` 2개만 있습니다.

## 2. Cloudflare Pages 시크릿

- `wrangler pages secret put RESEND_API_KEY --project-name event-pick` (프로덕션) 으로 등록.
- `wrangler pages secret list` 확인: `ADMIN_EMAILS`·`AUTH_SECRET`·`GOOGLE_CLIENT_ID`·`GOOGLE_CLIENT_SECRET`·`KAKAO_CLIENT_ID`·`KAKAO_CLIENT_SECRET` **모두 그대로** + `RESEND_API_KEY` 추가. 기존 값은 하나도 바뀌지 않았습니다.
- `NEWSLETTER_FROM` 은 넣지 않았습니다(기본값이 `이벤트픽 <admin@cones.info>`).

## 3. `/admin` → 📬 뉴스레터 탭

| 확인 | 결과 |
| --- | --- |
| 상태 배지 | **`발송 준비 완료 · Resend API`** (이전: `발송 키 미등록`) — `evidence/v212-2026-12-11/admin-newsletter-ready-resend.png` |
| 보내는 사람 | `이벤트픽 <admin@cones.info>` |
| ⚡ 마감임박 자동 채우기 | 제목 `[이벤트픽] 이번 주 마감 8건 · 무료 응모 5건`, 마감임박 8건 + 무료 응모 5건 본문 생성, 미리보기 렌더 — `admin-newsletter-filled-preview.png` |
| 🧪 테스트 발송 | `테스트 메일을 hijun671@gmail.com 로 보냈습니다.` |
| 발송 이력 | 1건 · `2026.12.11 14:02` · 테스트 · 1명 발송 · **Resend** · 전한일(hijun67) — `admin-newsletter-send-history.png` |

## 4. 실제 수신 확인 (`hijun671@gmail.com`)

| 항목 | 값 |
| --- | --- |
| 도착 | 2026-12-11 23:02:25 KST (Gmail thread `1a26569912e3aaa6`) |
| 보낸사람 | `"이벤트픽" <admin@cones.info>` |
| 제목 | `[테스트] [이벤트픽] 이번 주 마감 8건 · 무료 응모 5건` |
| Gmail 라벨 | `UNREAD`, `CATEGORY_UPDATES`, **`SPAM`** |
| 인증 | `dkim=pass header.i=@cones.info header.s=resend`, `dkim=pass @amazonses.com`, `spf=pass ... @rsend.cones.info` |
| Return-Path | `…@rsend.cones.info` (Resend 커스텀 리턴패스) |
| Resend 대시보드 | Status **Delivered** — `resend-dashboard-delivered.png` |

- 본문은 텍스트 파트까지 정상(마감 임박 8건·무료 응모 5건·전체 목록 링크 `https://event.cones.info`).
- 테스트 발송에는 `List-Unsubscribe` 헤더와 해지 푸터가 붙지 않습니다(구독자 전용 토큰이 없으므로). 전체 발송에는 붙습니다.

### 스팸함으로 간 이유(추정)와 개선 방향

인증(SPF·DKIM)은 모두 통과했으므로 인증 실패가 아니라 **새 발신 도메인 평판** 문제로 봅니다. `cones.info`가 대량 발송 이력이 없고, 첫 메일이 홍보성 묶음 콘텐츠이며, 테스트 발송에는 `List-Unsubscribe`가 없는 점이 감점 요인일 수 있습니다.

1. 받는 사람이 스팸함에서 **‘스팸 아님’** 으로 한 번 표시하면 같은 도메인 발송 평판에 도움이 됩니다(가장 빠른 효과).
2. `_dmarc.cones.info` 를 `p=none` → `p=quarantine`(또는 `p=reject`)으로 올리고, 실제로 구독자에게 보낼 때는 `List-Unsubscribe`/`List-Unsubscribe-Post` 가 항상 붙도록 확인.
3. 발송량을 한 번에 늘리지 말고(현재 1일에 최대 100통 무료 한도) 구독자 수에 맞춰 조금씩.

## 5. 정리

- 배포용 **임시 Cloudflare API 토큰**(`event-pick-newsletter-temp-2026-12-11`, 권한 `계정.Cloudflare Pages` 1개)은 대시보드에서 **삭제**했고 `/user/tokens/verify` **HTTP 401 `Invalid API Token`** 을 확인했습니다.
- **Instinct 토큰 2개(`Instinct SNS autopost deploy`, `Instinct Workers deploy`)는 건드리지 않았습니다** — 삭제 후 토큰 목록에 그대로 남아 있음을 확인.
- 볼트의 임시 `CLOUDFLARE_API_TOKEN` 항목도 삭제했습니다. 남은 것은 `RESEND_API_KEY_EVENTPICK` 하나입니다.

## 남은 일

- 구독자가 아직 0명이라 **📮 전체 구독자 발송**은 구독 폼으로 주소가 쌓인 뒤 실제로 쓸 수 있습니다.
- Preview 환경에는 `RESEND_API_KEY` 를 넣지 않았습니다(프로덕션만). 필요하면 같은 방법으로 추가.
- 위 4절의 스팸 평판 개선(DMARC 강화·List-Unsubscribe 상시 적용)은 다음 손질 후보.
