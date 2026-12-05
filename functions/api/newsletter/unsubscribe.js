import { unsubscribe } from '../../../server/newsletter.mjs';

// GET  /api/newsletter/unsubscribe?token=... — 해지 확인 화면(또는 ?format=json 으로 상태 확인)
// POST /api/newsletter/unsubscribe — 확인 화면의 버튼으로 해지 실행(JSON 본문도 지원)
export const onRequestGet = (context) => unsubscribe(context);
export const onRequestPost = (context) => unsubscribe(context);
