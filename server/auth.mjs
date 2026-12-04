// 회원·세션 — 비밀번호는 솔트 + PBKDF2-SHA256, 세션은 무작위 토큰의 HMAC 해시를 KV에 두고
// HttpOnly; Secure; SameSite=Lax 쿠키로만 주고받습니다.

export const SESSION_COOKIE = 'ep_session';
export const SESSION_TTL = 60 * 60 * 24 * 14; // 14일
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

export function publicUser(user) {
  if (!user) return null;
  return { loginId: user.loginId, name: user.name || user.loginId, createdAt: user.createdAt };
}

export async function findUserByLogin(store, loginId) {
  const id = await store.getText(`login:${normalizeLogin(loginId)}`);
  if (!id) return null;
  return store.get(`user:${id}`);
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
    hash: await pbkdf2Hex(await hmacHex(secret, `pw:${password}`), salt),
    iterations: PBKDF2_ITERATIONS,
    pepper: 'hmac-sha256',
    createdAt: new Date().toISOString(),
  };
  await store.put(`user:${id}`, user);
  await store.putText(`login:${login}`, id);
  if (user.email) await store.putText(`email:${user.email}`, id);
  return { user };
}

export async function verifyPassword(user, password, secret) {
  if (!user || !user.salt || !user.hash) return false;
  const material = user.pepper === 'hmac-sha256' ? await hmacHex(secret, `pw:${password}`) : String(password);
  const candidate = await pbkdf2Hex(material, user.salt, Number(user.iterations) || PBKDF2_ITERATIONS);
  return timingSafeEqual(candidate, user.hash);
}

/* ---------- 세션 ---------- */

async function sessionKey(token, secret) {
  return `sess:${await hmacHex(secret, token)}`;
}

export async function createSession(store, userId, secret) {
  const token = randomToken();
  await store.put(await sessionKey(token, secret), { userId, createdAt: new Date().toISOString() }, { expirationTtl: SESSION_TTL });
  return token;
}

export async function destroySession(store, token, secret) {
  if (token) await store.del(await sessionKey(token, secret));
}

export async function sessionUser(request, store, secret) {
  const { readCookie } = await import('./http.mjs');
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const session = await store.get(await sessionKey(token, secret));
  if (!session || !session.userId) return null;
  const user = await store.get(`user:${session.userId}`);
  return user || null;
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
