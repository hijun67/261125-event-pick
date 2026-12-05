import { oauthCallback } from '../../../../server/oauth.mjs';

// GET /api/auth/callback/naver — 네이버 로그인 콜백
export const onRequestGet = (context) => oauthCallback(context, 'naver');
