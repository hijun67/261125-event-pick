import { changePassword } from '../../../server/api.mjs';

// POST /api/auth/change-password — 로그인한 아이디·비밀번호 회원이 비밀번호를 바꿉니다(미로그인 401).
export const onRequestPost = (context) => changePassword(context);
