import { adminNewsletterSend } from '../../../../server/newsletter.mjs';

// POST /api/admin/newsletter/send — { mode:'test'|'broadcast', subject, html, text, to?, offset? } (관리자만)
// 발송 수단(RESEND_API_KEY·NEWSLETTER_WEBHOOK_URL)이 없으면 409 not_configured 로 정직하게 알립니다.
export const onRequestPost = (context) => adminNewsletterSend(context);
