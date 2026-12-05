import { createContact } from '../../server/admin.mjs';

// POST /api/contact — 개인정보·운영 문의 접수 (관리자 화면에서 읽음)
export const onRequestPost = (context) => createContact(context);
