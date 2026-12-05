import { oauthCallback } from '../../../../server/oauth.mjs';

// GET /api/auth/callback/google — 구글 로그인 콜백 (state 검증 → 토큰 → 프로필 → 회원 저장 → 세션)
export const onRequestGet = (context) => oauthCallback(context, 'google');
