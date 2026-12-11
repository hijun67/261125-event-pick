# 📮 뉴스레터 발송 연결 방법 (이벤트픽 `/admin`)

`/admin` → **📬 뉴스레터** 탭은 작성·미리보기·발송 이력까지는 항상 되고,
**실제 메일 발송**만 아래 둘 중 하나를 Cloudflare Pages에 넣으면 켜집니다.
(넣지 않으면 화면에 `발송 키 미등록` 배지가 뜨고, 발송 API는 `409 not_configured` 를 돌려줍니다. 보낸 척하지 않습니다.)

## 1) Resend (권장 · 뉴스레터/자동 발송용)

1. https://resend.com 가입 → **Domains → Add Domain** 에 `cones.info` 입력.
2. 화면이 주는 DNS 레코드(SPF `TXT`, DKIM `TXT`, 선택 `MX`)를 Cloudflare DNS에 그대로 추가 → **Verify**.
3. **API Keys → Create API Key** (권한: `Sending access`) → 키 복사.
4. Cloudflare Pages `event-pick` → **Settings → Variables and Secrets** 에 추가
   - `RESEND_API_KEY` = `re_...` (Secret)
   - `NEWSLETTER_FROM` = `이벤트픽 <admin@cones.info>` (선택, 기본값과 같음)
5. `/admin` → 📬 뉴스레터 탭을 새로 열면 배지가 **`발송 준비 완료 · Resend API`** 로 바뀝니다. (환경변수는 다음 요청부터 바로 적용, 재배포 불필요)

무료 한도: 월 3,000통 · 하루 100통. 도메인 인증 전에는 `onboarding@resend.dev` 로만 보낼 수 있습니다.

## 2) Google Apps Script 웹앱 (Resend 없이 Gmail로)

`NEWSLETTER_WEBHOOK_URL` 하나로도 발송할 수 있습니다. 웹훅은 아래 JSON을 **한 번** 받습니다.

```json
{
  "from": "이벤트픽 <admin@cones.info>",
  "token": "(NEWSLETTER_WEBHOOK_TOKEN 과 같은 값이면 검사용)",
  "kind": "test | broadcast",
  "subject": "제목",
  "site": "https://event.cones.info",
  "messages": [
    { "to": "sub@example.com", "subject": "제목", "html": "<p>...</p>", "text": "...", "unsubscribeUrl": "https://event.cones.info/api/newsletter/unsubscribe?token=..." }
  ]
}
```

Apps Script 예시 (Gmail 할당량: 무료 계정 하루 100통):

```js
const TOKEN = '여기에 NEWSLETTER_WEBHOOK_TOKEN 과 같은 값';

function doPost(e) {
  const data = JSON.parse(e.postData.contents);
  if (TOKEN && data.token !== TOKEN) return ContentService.createTextOutput('forbidden');
  let sent = 0;
  (data.messages || []).forEach(function (m) {
    MailApp.sendEmail({
      to: m.to,
      subject: m.subject,
      htmlBody: m.html,
      body: m.text || '',
      name: '이벤트픽',
      replyTo: 'admin@cones.info'
    });
    sent += 1;
  });
  return ContentService
    .createTextOutput(JSON.stringify({ ok: true, sent: sent }))
    .setMimeType(ContentService.MimeType.JSON);
}
```

배포: **배포 → 새 배포 → 웹 앱**, 실행 계정 `나`, 액세스 `모든 사용자` → 나온 `https://script.google.com/macros/s/.../exec` 주소를
Cloudflare Pages의 `NEWSLETTER_WEBHOOK_URL` 에 넣습니다. (Apps Script는 커스텀 헤더를 못 넣으므로 `List-Unsubscribe` 헤더는 빠지고, 본문 푸터의 해지 링크로 대신합니다.)

## 발송 규칙 (서버가 지키는 것)

- **구독중(`status: active`) 주소에게만** 보냅니다. 해지 주소는 건너뜁니다.
- 받는 사람마다 **그 사람 전용 해지 링크**가 붙습니다 (`nl_xxx.<HMAC>` 계산형 토큰, 저장소 쓰기 없음).
- 한 번에 **40명까지** 읽고 보냅니다(Workers 요청당 KV/fetch 한도). 남으면 버튼이 `📮 이어서 보내기 (남은 N명)` 로 바뀝니다.
- 1분 잠금으로 두 번 눌러도 같은 사람에게 두 번 가지 않습니다.
- 발송 결과는 KV `nl:log:<시각>:<id>` 에 남고, 이력에는 **가린 주소·성공/실패 수·실패 원인**만 저장합니다(본문 전체 저장 안 함).
- 발송 서비스가 오류를 돌려주면 `502 send_failed` 와 원인을 화면에 보여 주고, 실패도 이력에 남깁니다.
