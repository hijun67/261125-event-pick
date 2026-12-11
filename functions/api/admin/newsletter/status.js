import { adminNewsletterStatus } from '../../../../server/newsletter.mjs';

// GET /api/admin/newsletter/status — 발송 수단(RESEND_API_KEY·NEWSLETTER_WEBHOOK_URL) 준비 상태·구독자 수·최근 이력 (관리자만)
export const onRequestGet = (context) => adminNewsletterStatus(context);
