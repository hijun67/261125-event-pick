import { oauthCallback } from '../../../../server/oauth.mjs';

// GET /api/auth/callback/kakao — 카카오 로그인 콜백
export const onRequestGet = (context) => oauthCallback(context, 'kakao');
