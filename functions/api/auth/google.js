import { startOAuth } from '../../../server/oauth.mjs';

// GET /api/auth/google — 구글 로그인 시작 (없으면 '로그인 키 등록 대기 중' 안내로 돌려보냄)
export const onRequestGet = (context) => startOAuth(context, 'google');
