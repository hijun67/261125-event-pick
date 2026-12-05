import { providerStatus } from '../../../server/oauth.mjs';
import { json } from '../../../server/http.mjs';

// GET /api/auth/providers — 화면이 소셜 로그인 버튼 상태를 정할 때 쓰는 공개 정보 (키 유무만)
export const onRequestGet = ({ env }) => json({ ok: true, providers: providerStatus(env) });
