import { adminNewsletterDelete, adminNewsletterSubscribers } from '../../../../server/newsletter.mjs';

// GET    /api/admin/newsletter/subscribers            — 구독자 목록 (관리자만, ?format=csv 로 CSV 내보내기)
// DELETE /api/admin/newsletter/subscribers?id=...     — 구독자 한 명 삭제 (관리자만)
export const onRequestGet = (context) => adminNewsletterSubscribers(context);
export const onRequestDelete = (context) => adminNewsletterDelete(context);
