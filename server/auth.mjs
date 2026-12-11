// 회원·세션 — 비밀번호는 솔트 + PBKDF2-SHA256, 세션은 무작위 토큰의 HMAC 해시를 KV에 두고
// HttpOnly; Secure; SameSite=Lax 쿠키로만 주고받습니다.

export const SESSION_COOKIE = 'ep_session';
// 세션은 로그인 후 정확히 1시간(3,600초) 뒤 만료됩니다. 쿠키·KV TTL·레코드의 expiresAt 이 모두 같은 값을 씁니다.
export const SESSION_TTL = 60 * 60; // 1시간 (초)
export const SESSION_TTL_MS = SESSION_TTL * 1000;
export const KV_MIN_TTL = 60; // Cloudflare KV expirationTtl 최소값(초)
// Cloudflare Workers 무료 플랜은 요청당 CPU 10ms입니다. PBKDF2 반복은 그 안에 들어가도록 25,000회로 두고,
// AUTH_SECRET으로 비밀번호를 한 번 더 감싸(pepper) 오프라인 대입 공격에 비밀키가 필요하게 했습니다.
const PBKDF2_ITERATIONS = 25000;
const MAX_LOGIN_FAILS = 8;
const LOGIN_WINDOW = 60 * 10;

const enc = new TextEncoder();

/* ---------- 바이트·문자열 ---------- */

function bytesToHex(bytes) {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}

export function base64ToBytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

function randomBytes(n) {
  return crypto.getRandomValues(new Uint8Array(n));
}

export function randomToken(bytes = 32) {
  return bytesToBase64(randomBytes(bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function randomSalt() {
  return bytesToBase64(randomBytes(16));
}

export function randomId(prefix = '') {
  return `${prefix}${bytesToHex(randomBytes(9))}`;
}

export function timingSafeEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/* ---------- 해시 ---------- */

export async function pbkdf2Hex(password, salt, iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: base64ToBytes(salt), iterations },
    key,
    256,
  );
  return bytesToHex(bits);
}

export async function sha256Hex(text) {
  return bytesToHex(await crypto.subtle.digest('SHA-256', enc.encode(String(text))));
}

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return bytesToHex(await crypto.subtle.sign('HMAC', key, enc.encode(String(text))));
}

export function secretOf(env) {
  const secret = env && env.AUTH_SECRET;
  if (!secret || String(secret).length < 16) {
    throw new Error('AUTH_SECRET is not configured');
  }
  return String(secret);
}

/* ---------- KV 저장소 ---------- */

export function storeOf(env) {
  const kv = env && env.EVENTPICK_KV;
  if (!kv || typeof kv.get !== 'function') {
    throw new Error('EVENTPICK_KV binding is missing');
  }
  return {
    async get(key) {
      return kv.get(key, 'json');
    },
    async put(key, value, opts) {
      await kv.put(key, JSON.stringify(value), opts);
    },
    async del(key) {
      await kv.delete(key);
    },
    // 문자열·이미지처럼 JSON이 아닌 값을 그대로 넣고 꺼낼 때
    async getText(key) {
      return kv.get(key, 'text');
    },
    async putText(key, value, opts) {
      await kv.put(key, String(value), opts);
    },
    // 관리자 화면의 회원·응모 현황처럼 접두어로 키를 훑어야 할 때 (KV list API)
    async list(prefix, limit = 1000) {
      if (typeof kv.list !== 'function') return [];
      const names = [];
      let cursor;
      do {
        const page = await kv.list({ prefix, cursor, limit: Math.max(1, Math.min(1000, limit - names.length)) });
        for (const key of page.keys || []) names.push(key.name);
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor && names.length < limit);
      return names;
    },
  };
}

/* ---------- 회원 ---------- */

export const LOGIN_RE = /^[a-z0-9][a-z0-9_-]{3,19}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeLogin(loginId) {
  return String(loginId || '').trim().toLowerCase();
}

export function validateRegistration(input = {}) {
  const errors = [];
  const loginId = normalizeLogin(input.loginId);
  const password = String(input.password || '');
  const name = String(input.name || '').trim();
  const email = String(input.email || '').trim();
  if (!LOGIN_RE.test(loginId)) errors.push('아이디는 영문 소문자·숫자로 시작하는 4~20자(영문·숫자·_·-)여야 합니다.');
  if (password.length < 10 || password.length > 200) errors.push('비밀번호는 10자 이상이어야 합니다.');
  else if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) errors.push('비밀번호에 영문과 숫자를 모두 넣어 주세요.');
  if (name.length > 40) errors.push('이름은 40자까지입니다.');
  if (email && !EMAIL_RE.test(email)) errors.push('이메일 형식을 확인해 주세요.');
  return { errors, loginId, password, name, email };
}

/* ---------- 관리자 ---------- */

// 비밀번호 계정 'hijun67'은 이 사이트의 주인 계정이라 항상 관리자입니다.
// 그 밖의 관리자는 Cloudflare 환경변수 ADMIN_LOGIN_IDS·ADMIN_EMAILS 로 지정하거나,
// 관리자 화면에서 다른 회원의 role을 'admin'으로 올려 지정합니다(ADMIN_*/role 은 저장소에만 있음).
export const PRIMARY_ADMIN_LOGIN = 'hijun67';

function csvSet(value) {
  return new Set(String(value || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export function adminLogins(env) {
  const set = csvSet(env && env.ADMIN_LOGIN_IDS);
  set.add(PRIMARY_ADMIN_LOGIN);
  return set;
}

export function adminEmails(env) {
  return csvSet(env && env.ADMIN_EMAILS);
}

export function isAdminUser(user, env) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (adminLogins(env).has(normalizeLogin(user.loginId))) return true;
  if (user.email && adminEmails(env).has(String(user.email).toLowerCase())) return true;
  return false;
}

export function publicUser(user, env) {
  if (!user) return null;
  return {
    id: user.id,
    loginId: user.loginId,
    name: user.name || user.loginId,
    provider: user.provider || 'local',
    role: isAdminUser(user, env) ? 'admin' : 'member',
    createdAt: user.createdAt,
  };
}

export async function findUserByLogin(store, loginId) {
  const id = await store.getText(`login:${normalizeLogin(loginId)}`);
  if (!id) return null;
  return store.get(`user:${id}`);
}

/** 비밀번호 해시 — 가입과 변경이 같은 방식(계정별 솔트 + AUTH_SECRET pepper + PBKDF2-SHA256)을 쓰도록 한곳에 둡니다. */
async function passwordHash(password, salt, secret) {
  return pbkdf2Hex(await hmacHex(secret, `pw:${password}`), salt);
}

export async function createUser(store, { loginId, password, name, email }, secret) {
  const login = normalizeLogin(loginId);
  if (await store.getText(`login:${login}`)) {
    return { error: 'login_taken', message: '이미 사용 중인 아이디입니다.' };
  }
  if (email && (await store.getText(`email:${email.toLowerCase()}`))) {
    return { error: 'email_taken', message: '이미 가입된 이메일입니다.' };
  }
  const salt = randomSalt();
  const id = randomId('u_');
  const user = {
    id,
    loginId: login,
    name: String(name || login).trim() || login,
    email: email ? email.toLowerCase() : '',
    salt,
    hash: await passwordHash(password, salt, secret),
    iterations: PBKDF2_ITERATIONS,
    pepper: 'hmac-sha256',
    createdAt: new Date().toISOString(),
  };
  await store.put(`user:${id}`, user);
  await store.putText(`login:${login}`, id);
  if (user.email) await store.putText(`email:${user.email}`, id);
  return { user };
}

/* ---------- 소셜 로그인 회원 (자동 회원가입) ---------- */

const SOCIAL_PROVIDERS = new Set(['google', 'naver', 'kakao']);

export function socialLoginId(provider, sub, secret) {
  // 소셜 계정의 로그인 아이디는 provider + sub 해시로만 만듭니다(원문 식별자를 아이디에 남기지 않음).
  return hmacHex(secret, `sub:${provider}:${sub}`).then((h) => `s_${provider}_${h.slice(0, 16)}`);
}

/**
 * 구글·네이버·카카오 로그인 콜백에서 부르는 회원 저장.
 * - 처음 로그인하면 user:<id> 회원 레코드와 USER:<provider>:<sub> 프로필을 함께 만들어 회원가입 처리합니다.
 * - 다시 로그인하면 같은 회원(id)으로 이름·이메일·사진만 갱신합니다.
 */
export async function upsertSocialUser(store, { provider, sub, name, email, picture }, secret) {
  const p = String(provider || '').toLowerCase();
  if (!SOCIAL_PROVIDERS.has(p)) throw new Error('unknown social provider');
  const socialId = String(sub || '').trim();
  if (!socialId) throw new Error('missing social subject');

  const profileKey = `USER:${p}:${socialId}`;
  const existingProfile = await store.get(profileKey);
  const now = new Date().toISOString();
  let user = existingProfile && existingProfile.id ? await store.get(`user:${existingProfile.id}`) : null;
  const cleanName = String(name || '').trim().slice(0, 40);
  const cleanEmail = String(email || '').trim().toLowerCase().slice(0, 120);
  const cleanPicture = /^https?:\/\//.test(String(picture || '')) ? String(picture).slice(0, 500) : '';

  if (!user) {
    const id = randomId('u_');
    user = {
      id,
      loginId: await socialLoginId(p, socialId, secret),
      name: cleanName || `${p} 사용자`,
      email: cleanEmail,
      provider: p,
      sub: socialId,
      picture: cleanPicture,
      social: true,
      createdAt: now,
    };
  } else {
    user = {
      ...user,
      name: cleanName || user.name,
      email: cleanEmail || user.email || '',
      picture: cleanPicture || user.picture || '',
      updatedAt: now,
    };
  }
  await store.put(`user:${user.id}`, user);

  const profile = {
    ...(existingProfile || {}),
    id: user.id,
    provider: p,
    sub: socialId,
    name: user.name,
    email: user.email || '',
    picture: user.picture || '',
    role: (existingProfile && existingProfile.role) || user.role || 'member',
    createdAt: (existingProfile && existingProfile.createdAt) || now,
    updatedAt: now,
  };
  await store.put(profileKey, profile);
  // 관리자 화면의 회원 목록·현황이 소셜 프로필에서 바로 읽히도록 user:<id> 레코드에도 role을 맞춥니다.
  if (user.role !== profile.role) {
    user = { ...user, role: profile.role };
    await store.put(`user:${user.id}`, user);
  }
  return { user, profile, created: !existingProfile };
}

/** 관리자 화면에서 다른 회원의 관리자 권한을 켜고 끌 때 사용합니다. */
export async function setUserRole(store, userId, role) {
  const user = await store.get(`user:${userId}`);
  if (!user) return null;
  const next = { ...user, role: role === 'admin' ? 'admin' : 'member', updatedAt: new Date().toISOString() };
  await store.put(`user:${userId}`, next);
  if (next.provider && next.sub && next.provider !== 'local') {
    const key = `USER:${next.provider}:${next.sub}`;
    const profile = await store.get(key);
    if (profile) await store.put(key, { ...profile, role: next.role, updatedAt: next.updatedAt });
  }
  return next;
}

export async function verifyPassword(user, password, secret) {
  if (!user || !user.salt || !user.hash) return false;
  const material = user.pepper === 'hmac-sha256' ? await hmacHex(secret, `pw:${password}`) : String(password);
  const candidate = await pbkdf2Hex(material, user.salt, Number(user.iterations) || PBKDF2_ITERATIONS);
  return timingSafeEqual(candidate, user.hash);
}

/* ---------- 비밀번호 변경 ---------- */

export const PASSWORD_MIN_LENGTH = 10;

/** 새 비밀번호 규칙 — 가입(validateRegistration)과 같은 기준입니다. 통과하면 빈 문자열을 돌려줍니다. */
export function validateNewPassword(password) {
  const pw = String(password == null ? '' : password);
  if (pw.length < PASSWORD_MIN_LENGTH || pw.length > 200) return `비밀번호는 ${PASSWORD_MIN_LENGTH}자 이상이어야 합니다.`;
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return '비밀번호에 영문과 숫자를 모두 넣어 주세요.';
  return '';
}

/** 아이디·비밀번호로 가입한 계정인지. 소셜 전용 회원은 해시가 없어 비밀번호 변경 대상이 아닙니다. */
export function isPasswordAccount(user) {
  if (!user || !user.salt || !user.hash) return false;
  return !user.provider || user.provider === 'local';
}

/**
 * 새 비밀번호를 같은 방식의 새 솔트·해시로 바꿔 회원 레코드에 저장합니다.
 * 로그인(/api/auth/login)과 세션 검증(/admin 포함)이 모두 이 `user:<id>` 레코드를 읽으므로 바꾼 비밀번호가 바로 적용됩니다.
 */
export async function setUserPassword(store, user, newPassword, secret) {
  const salt = randomSalt();
  const now = new Date().toISOString();
  const next = {
    ...user,
    salt,
    hash: await passwordHash(newPassword, salt, secret),
    iterations: PBKDF2_ITERATIONS,
    pepper: 'hmac-sha256',
    passwordChangedAt: now,
    updatedAt: now,
  };
  await store.put(`user:${user.id}`, next);
  return next;
}

/* ---------- 세션 ---------- */

async function sessionKey(token, secret) {
  return `sess:${await hmacHex(secret, token)}`;
}

export async function createSession(store, userId, secret, now = Date.now()) {
  const token = randomToken();
  const expiresAt = now + SESSION_TTL_MS;
  // 쿠키 Max-Age·KV TTL 모두 3,600초. 레코드의 expiresAt 검사로 1시간 정각에 정확히 끊습니다.
  await store.put(await sessionKey(token, secret), {
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt,
  }, { expirationTtl: SESSION_TTL });
  return token;
}

export async function destroySession(store, token, secret) {
  if (token) await store.del(await sessionKey(token, secret));
}

/** 세션 키·레코드를 읽고 1시간 만료를 검사합니다(만료됐으면 키를 지우고 null). */
async function readSession(store, token, secret, now = Date.now()) {
  if (!token) return null;
  const key = await sessionKey(token, secret);
  const session = await store.get(key);
  if (!session || !session.userId) return null;
  // expiresAt 이 없던 옛 세션은 만들어진 때로부터 1시간 뒤 만료된 것으로 봅니다.
  const createdAtMs = Date.parse(session.createdAt || '');
  const expiresAt = Number(session.expiresAt) || (Number.isFinite(createdAtMs) ? createdAtMs + SESSION_TTL_MS : 0);
  if (!expiresAt || now >= expiresAt) {
    try { await store.del(key); } catch (e) { /* 만료 세션 정리 실패는 무시합니다 */ }
    return null;
  }
  return { key, session, expiresAt };
}

export async function sessionUser(request, store, secret, now = Date.now()) {
  const { readCookie } = await import('./http.mjs');
  const found = await readSession(store, readCookie(request, SESSION_COOKIE), secret, now);
  if (!found) return null;
  const user = await store.get(`user:${found.session.userId}`);
  return user || null;
}

/**
 * 이 세션이 '뉴스픽 기사 보고 입장' 게이트를 통과했는지.
 * 세션 KV 레코드에 gateAt 이 남아 있으면 통과 — 세션은 매일 자정에 만료되므로
 * 다음 날 새로 로그인하면 다시 게이트가 뜽니다.
 */
export async function sessionGatePassed(request, store, secret, now = Date.now()) {
  const { readCookie } = await import('./http.mjs');
  const found = await readSession(store, readCookie(request, SESSION_COOKIE), secret, now);
  return Boolean(found && found.session.gateAt);
}

/** 게이트 통과 표시 — 세션 남은 시간(자정까지)만큼만 저장 */
export async function markSessionGate(request, store, secret, now = Date.now()) {
  const { readCookie } = await import('./http.mjs');
  const found = await readSession(store, readCookie(request, SESSION_COOKIE), secret, now);
  if (!found) return false;
  const ttl = Math.max(KV_MIN_TTL, Math.ceil((found.expiresAt - now) / 1000));
  await store.put(found.key, { ...found.session, gateAt: new Date(now).toISOString() }, { expirationTtl: ttl });
  return true;
}

/* ---------- 로그인 시도 제한 ---------- */

export async function checkLoginRate(store, request, loginId) {
  const { clientIp } = await import('./http.mjs');
  const key = `rl:login:${clientIp(request)}:${normalizeLogin(loginId)}`;
  const raw = await store.getText(key);
  const count = Number(raw || 0);
  return { blocked: count >= MAX_LOGIN_FAILS, key, count };
}

export async function noteLoginFailure(store, key) {
  const raw = await store.getText(key);
  const count = Number(raw || 0) + 1;
  await store.putText(key, String(count), { expirationTtl: LOGIN_WINDOW });
  return count;
}

export async function clearLoginFailures(store, key) {
  await store.del(key);
}

/* ---------- 인증 확인 ---------- */

export function sessionMaxAge() {
  return SESSION_TTL;
}
