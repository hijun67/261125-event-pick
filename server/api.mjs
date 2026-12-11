// API 핸들러 — Pages Functions 라우트는 이 파일의 함수만 호출합니다.
// 테스트도 같은 함수를 호출하므로, 검증한 동작과 배포본의 동작이 같습니다.

import {
  ApiError, clientIp, guard, isSameOrigin, json, readCookie, readJson,
  sessionCookie, clearedSessionCookie,
} from './http.mjs';
import {
  SESSION_COOKIE, checkLoginRate, clearLoginFailures, createSession, createUser, destroySession,
  findUserByLogin, isPasswordAccount, markSessionGate, normalizeLogin, noteLoginFailure, publicUser, secretOf,
  sessionGatePassed, sessionMaxAge, sessionUser, setUserPassword, storeOf, validateNewPassword, validateRegistration, verifyPassword,
} from './auth.mjs';
import {
  createForUser, deleteForUser, getForUser, imageForUser, listForUser, updateForUser,
} from './submissions.mjs';

function assertSameOrigin(request) {
  if (!isSameOrigin(request)) throw new ApiError(403, 'forbidden_origin', '허용되지 않은 요청입니다.');
}

async function requireUser({ request, env }) {
  const store = storeOf(env);
  const secret = secretOf(env);
  const user = await sessionUser(request, store, secret);
  if (!user) throw new ApiError(401, 'unauthorized', '로그인이 필요합니다.');
  return { store, secret, user };
}

/* ---------- /api/auth/register ---------- */

export const register = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const body = await readJson(ctx.request, 64 * 1024);
  const { errors, loginId, password, name, email } = validateRegistration(body);
  if (errors.length) throw new ApiError(400, 'invalid_registration', errors[0], { errors });
  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);
  const result = await createUser(store, { loginId, password, name, email }, secret);
  if (result.error) {
    throw new ApiError(409, result.error, result.message);
  }
  const token = await createSession(store, result.user.id, secret);
  return json({ ok: true, user: publicUser(result.user, ctx.env) }, 201, {
    'set-cookie': sessionCookie(SESSION_COOKIE, token, sessionMaxAge()),
  });
});

/* ---------- /api/auth/login ---------- */

export const login = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const body = await readJson(ctx.request, 64 * 1024);
  const loginId = normalizeLogin(body.loginId);
  const password = String(body.password || '');
  if (!loginId || !password) throw new ApiError(400, 'missing_credentials', '아이디와 비밀번호를 입력해 주세요.');

  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);
  const rate = await checkLoginRate(store, ctx.request, loginId);
  if (rate.blocked) {
    throw new ApiError(429, 'too_many_attempts', '로그인 시도가 너무 많습니다. 10분 뒤 다시 시도해 주세요.');
  }
  const user = await findUserByLogin(store, loginId);
  const okPassword = await verifyPassword(user, password, secret);
  if (!user || !okPassword) {
    await noteLoginFailure(store, rate.key);
    throw new ApiError(401, 'invalid_credentials', '아이디 또는 비밀번호가 맞지 않습니다.');
  }
  await clearLoginFailures(store, rate.key);
  const token = await createSession(store, user.id, secret);
  return json({ ok: true, user: publicUser(user, ctx.env) }, 200, {
    'set-cookie': sessionCookie(SESSION_COOKIE, token, sessionMaxAge()),
  });
});

/* ---------- /api/auth/logout ---------- */

export const logout = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);
  const token = readCookie(ctx.request, SESSION_COOKIE);
  await destroySession(store, token, secret);
  return json({ ok: true }, 200, { 'set-cookie': clearedSessionCookie(SESSION_COOKIE) });
});

/* ---------- /api/auth/me ---------- */

export const me = guard(async (ctx) => {
  const { user, store, secret } = await requireUser(ctx);
  const gatePassed = await sessionGatePassed(ctx.request, store, secret);
  return json({ ok: true, user: publicUser(user, ctx.env), gatePassed });
});

/* ---------- /api/auth/gate ---------- */

// `오늘의 추천 이슈(뉴스픽) 보고 입장` 게이트 통과 표시. 세션 레코드에 남기며, 세션이 자정에 만료되면 함께 사라집니다.
export const gate = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const { store, secret } = await requireUser(ctx);
  const marked = await markSessionGate(ctx.request, store, secret);
  if (!marked) throw new ApiError(401, 'unauthorized', '로그인이 필요합니다.');
  return json({ ok: true, gatePassed: true });
});

/* ---------- /api/auth/change-password ---------- */

// 현재 비밀번호를 틀리는 시도도 로그인처럼 제한합니다(세션을 훔친 쪽이 현재 비밀번호를 계속 대입하는 것을 막습니다).
const PW_CHANGE_MAX_FAILS = 8;
const PW_CHANGE_WINDOW = 60 * 10;

export const changePassword = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const { store, secret, user } = await requireUser(ctx);
  const body = await readJson(ctx.request, 16 * 1024);
  if (!isPasswordAccount(user)) {
    throw new ApiError(400, 'social_account', '소셜 로그인으로 가입한 계정에는 비밀번호가 없습니다. 사용 중인 소셜 계정으로 로그인해 주세요.');
  }

  const currentPassword = String(body.currentPassword == null ? '' : body.currentPassword);
  const newPassword = String(body.newPassword == null ? '' : body.newPassword);
  const confirmPassword = body.confirmPassword == null ? '' : String(body.confirmPassword);
  if (!currentPassword) throw new ApiError(400, 'missing_current_password', '현재 비밀번호를 입력해 주세요.');
  if (!newPassword) throw new ApiError(400, 'missing_new_password', '새 비밀번호를 입력해 주세요.');
  if (confirmPassword && confirmPassword !== newPassword) {
    throw new ApiError(400, 'confirm_mismatch', '새 비밀번호와 새 비밀번호 확인이 서로 다릅니다.');
  }
  const weak = validateNewPassword(newPassword);
  if (weak) throw new ApiError(400, 'weak_password', weak);

  const rateKey = `rl:pwchange:${user.id}`;
  const fails = Number((await store.getText(rateKey)) || 0);
  if (fails >= PW_CHANGE_MAX_FAILS) {
    throw new ApiError(429, 'too_many_attempts', '현재 비밀번호를 여러 번 틀렸습니다. 10분 뒤 다시 시도해 주세요.');
  }
  if (!(await verifyPassword(user, currentPassword, secret))) {
    await store.putText(rateKey, String(fails + 1), { expirationTtl: PW_CHANGE_WINDOW });
    throw new ApiError(400, 'invalid_current_password', '현재 비밀번호가 맞지 않습니다.');
  }
  if (currentPassword === newPassword) {
    throw new ApiError(400, 'same_password', '지금 쓰는 비밀번호와 다른 새 비밀번호를 입력해 주세요.');
  }

  await store.del(rateKey);
  const updated = await setUserPassword(store, user, newPassword, secret);
  return json({ ok: true, user: publicUser(updated, ctx.env), changedAt: updated.passwordChangedAt });
});

/* ---------- /api/submissions ---------- */

export const listSubmissions = guard(async (ctx) => {
  const { store, user } = await requireUser(ctx);
  const items = await listForUser(store, user.id);
  return json({
    ok: true,
    count: items.length,
    items: items.map((s) => ({ ...s, imageCount: (s.images || []).length })),
  });
});

export const createSubmission = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const { store, user } = await requireUser(ctx);
  const body = await readJson(ctx.request);
  const sub = await createForUser(store, user.id, body);
  return json({ ok: true, item: { ...sub, imageCount: (sub.images || []).length } }, 201);
});

/* ---------- /api/submissions/:id ---------- */

export const readSubmission = guard(async (ctx) => {
  const { store, user } = await requireUser(ctx);
  const sub = await getForUser(store, user.id, ctx.params && ctx.params.id);
  if (!sub) throw new ApiError(404, 'not_found', '응모 내역을 찾을 수 없습니다.');
  return json({ ok: true, item: { ...sub, imageCount: (sub.images || []).length } });
});

export const patchSubmission = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const { store, user } = await requireUser(ctx);
  const body = await readJson(ctx.request);
  const sub = await updateForUser(store, user.id, ctx.params && ctx.params.id, body);
  if (!sub) throw new ApiError(404, 'not_found', '응모 내역을 찾을 수 없습니다.');
  return json({ ok: true, item: { ...sub, imageCount: (sub.images || []).length } });
});

export const removeSubmission = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const { store, user } = await requireUser(ctx);
  const removed = await deleteForUser(store, user.id, ctx.params && ctx.params.id);
  if (!removed) throw new ApiError(404, 'not_found', '응모 내역을 찾을 수 없습니다.');
  return json({ ok: true });
});

/* ---------- /api/submissions/:id/image/:idx ---------- */

export const submissionImage = guard(async (ctx) => {
  const { store, user } = await requireUser(ctx);
  const idx = Number((ctx.params && (ctx.params.idx ?? ctx.params.index)) || 0);
  if (!Number.isInteger(idx) || idx < 0) throw new ApiError(400, 'invalid_image', '이미지 번호가 올바르지 않습니다.');
  const image = await imageForUser(store, user.id, ctx.params && ctx.params.id, idx);
  if (!image) throw new ApiError(404, 'not_found', '이미지를 찾을 수 없습니다.');
  const { base64ToBytes } = await import('./auth.mjs');
  const bytes = base64ToBytes(image.data);
  return new Response(bytes, {
    status: 200,
    headers: {
      'content-type': image.meta.type,
      'content-length': String(bytes.byteLength),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename="evidence-${idx + 1}.${String(image.meta.type).split('/')[1] || 'bin'}"`,
    },
  });
});

export { clientIp };
