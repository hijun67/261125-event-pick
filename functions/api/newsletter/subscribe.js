import { subscribe } from '../../../server/newsletter.mjs';

// POST /api/newsletter/subscribe — 이메일 뉴스레터 구독 (수신 동의 필수·허니팟·IP별 제한)
export const onRequestPost = (context) => subscribe(context);
