import { startOAuth } from '../../../server/oauth.mjs';

// GET /api/auth/naver — 네이버 로그인 시작
export const onRequestGet = (context) => startOAuth(context, 'naver');
