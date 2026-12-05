import { startOAuth } from '../../../server/oauth.mjs';

// GET /api/auth/kakao — 카카오 로그인 시작
export const onRequestGet = (context) => startOAuth(context, 'kakao');
