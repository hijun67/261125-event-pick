import { adminNewsletterLogs } from '../../../../server/newsletter.mjs';

// GET /api/admin/newsletter/logs — 최근 발송 이력 20건 (관리자만)
export const onRequestGet = (context) => adminNewsletterLogs(context);
