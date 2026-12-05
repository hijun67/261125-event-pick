// 구글·네이버·카카오 로그인 (OAuth 2.0 Authorization Code)
// - 로그인을 시작하면 CSRF 방지 state 를 HttpOnly 쿠키(ep_oauth_state, 10분)에 담고 제공자 화면으로 302 합니다.
// - 콜백에서 state 를 검증하고, code → 토큰 → 프로필 순으로 받아 EVENTPICK_KV 에 회원을 만들거나 갱신한 뒤
//   기존 비밀번호 로그인과 같은 세션 쿠키(ep_session, 14일, KV 저장)를 발급합니다.
// - 키가 아직 없는 제공자는 화면으로 돌려보내 '로그인 키 등록 대기 중' 안내만 합니다(사이트는 그대로 동작).

import {
  SESSION_COOKIE, adminEmails, createSession, publicUser, secretOf, sessionMaxAge, setUserRole, storeOf, upsertSocialUser,
} from './auth.mjs';
import { ApiError, json, readCookie, sessionCookie } from './http.mjs';

export const STATE_COOKIE = 'ep_oauth_state';
const STATE_TTL = 60 * 10;
const PROVIDERS = ['google', 'naver', 'kakao'];
const NEXT_PATHS = new Set(['/mybox', '/admin']);

const CONFIG = {
  google: {
    label: '구글',
    idEnv: 'GOOGLE_CLIENT_ID',
    secretEnv: 'GOOGLE_CLIENT_SECRET',
    redirectEnv: 'GOOGLE_REDIRECT_URI',
    authEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    secretRequired: true,
  },
  naver: {
    label: '네이버',
    idEnv: 'NAVER_CLIENT_ID',
    secretEnv: 'NAVER_CLIENT_SECRET',
    redirectEnv: 'NAVER_REDIRECT_URI',
    authEndpoint: 'https://nid.naver.com/oauth2.0/authorize',
    tokenEndpoint: 'https://nid.naver.com/oauth2.0/token',
    scope: '',
    secretRequired: true,
  },
  kakao: {
    label: '카카오',
    idEnv: 'KAKAO_CLIENT_ID',
    secretEnv: 'KAKAO_CLIENT_SECRET',
    redirectEnv: 'KAKAO_REDIRECT_URI',
    authEndpoint: 'https://kauth.kakao.com/oauth/authorize',
    tokenEndpoint: 'https://kauth.kakao.com/oauth/token',
    scope: '',
    secretRequired: false,
  },
};

export function isProvider(provider) {
  return PROVIDERS.includes(String(provider || '').toLowerCase());
}

export function providerConfig(provider, env) {
  const conf = CONFIG[String(provider || '').toLowerCase()];
  if (!conf) return null;
  const clientId = String((env && env[conf.idEnv]) || '');
  const clientSecret = String((env && env[conf.secretEnv]) || '');
  return {
    ...conf,
    clientId,
    clientSecret,
    configured: Boolean(clientId && (clientSecret || !conf.secretRequired)),
  };
}

/** 화면이 로그인 버튼 상태를 정할 때 쓰는 공개 정보 — 비밀값은 절대 담지 않습니다. */
export function providerStatus(env) {
  const out = {};
  for (const p of PROVIDERS) out[p] = providerConfig(p, env).configured;
  return out;
}

function callbackUri(request, provider, env) {
  const conf = providerConfig(provider, env);
  const fixed = conf && env && env[conf.redirectEnv];
  if (fixed) return String(fixed);
  return `${new URL(request.url).origin}/api/auth/callback/${provider}`;
}

function sanitizeNext(raw) {
  const value = String(raw || '').trim();
  return NEXT_PATHS.has(value) ? value : '/mybox';
}

function redirect(location, cookies) {
  const headers = new Headers({ location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
  for (const cookie of cookies || []) headers.append('set-cookie', cookie);
  return new Response(null, { status: 302, headers });
}

function stateCookie(value, maxAge = STATE_TTL) {
  return `${STATE_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function wantsJson(request) {
  const url = new URL(request.url);
  return url.searchParams.get('format') === 'json' || /application\/json/i.test(request.headers.get('accept') || '');
}

// 로그인 뒤 돌아갈 곳은 /mybox 와 /admin 두 곳뿐이라, 쿠키에는 한 글자로만 적습니다.
function nextCode(next) {
  return sanitizeNext(next) === '/admin' ? 'a' : 'm';
}

function codeNext(code) {
  return String(code || '') === 'a' ? '/admin' : '/mybox';
}

export function parseStateCookie(value) {
  const raw = String(value || '');
  const dot = raw.indexOf('.');
  if (dot < 0) return { state: raw, next: '/mybox' };
  return { state: raw.slice(0, dot), next: codeNext(raw.slice(dot + 1)) };
}

function randomState() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function back(request, provider, reason, next = '/mybox') {
  const target = sanitizeNext(next);
  const url = new URL(target, new URL(request.url).origin);
  url.searchParams.set('login', reason);
  url.searchParams.set('provider', provider);
  return redirect(url.pathname + url.search, [stateCookie('', 0)]);
}

/* ---------- 로그인 시작 ---------- */

export async function startOAuth(ctx, provider) {
  const p = String(provider || '').toLowerCase();
  if (!isProvider(p)) throw new ApiError(404, 'unknown_provider', '지원하지 않는 로그인 방식입니다.');
  const { request, env } = ctx;
  const conf = providerConfig(p, env);
  const next = sanitizeNext(new URL(request.url).searchParams.get('next'));

  if (!conf.configured) {
    if (wantsJson(request)) {
      return json({
        ok: false,
        error: 'oauth_pending',
        provider: p,
        message: `${conf.label} 로그인 키가 아직 등록되지 않았습니다. 아이디·비밀번호로 로그인하거나 내 응모함에서 회원가입해 주세요.`,
      }, 503);
    }
    return redirect(`${next}?login=oauth_pending&provider=${p}`);
  }

  const state = randomState();
  const auth = new URL(conf.authEndpoint);
  auth.searchParams.set('response_type', 'code');
  auth.searchParams.set('client_id', conf.clientId);
  auth.searchParams.set('redirect_uri', callbackUri(request, p, env));
  auth.searchParams.set('state', state);
  if (conf.scope) auth.searchParams.set('scope', conf.scope);
  if (p === 'google') {
    auth.searchParams.set('access_type', 'online');
    auth.searchParams.set('prompt', 'select_account');
  }
  return redirect(auth.toString(), [stateCookie(`${state}.${nextCode(next)}`)]);
}

/* ---------- 콜백 ---------- */

async function exchangeToken(conf, provider, request, env, params) {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: conf.clientId,
    redirect_uri: callbackUri(request, provider, env),
    ...params,
  });
  if (conf.clientSecret) body.set('client_secret', conf.clientSecret);
  const res = await fetch(conf.tokenEndpoint, {
    method: 'POST',
    headers: {
      'content-type': provider === 'kakao' ? 'application/x-www-form-urlencoded;charset=utf-8' : 'application/x-www-form-urlencoded',
      accept: 'application/json',
    },
    body: body.toString(),
  });
  if (!res.ok) {
    // 네이버는 200 + error 필드로 실패를 돌려주는 경우가 있어 본문도 확인합니다.
    try {
      const detail = await res.json();
      if (detail && detail.access_token) return detail;
    } catch (e) { /* 본문이 JSON이 아니면 실패로 처리 */ }
    return null;
  }
  const token = await res.json().catch(() => null);
  if (!token || !token.access_token) return null;
  return token;
}

function pickGoogleUser(info) {
  if (!info || !info.sub) return null;
  return {
    sub: String(info.sub),
    name: info.name || info.email || '',
    email: info.email || '',
    picture: info.picture || '',
  };
}

function pickNaverUser(info) {
  const profile = info && info.response;
  if (!info || info.resultcode !== '00' || !profile || !profile.id) return null;
  return {
    sub: String(profile.id),
    name: profile.name || profile.nickname || '',
    email: profile.email || '',
    picture: profile.profile_image || '',
  };
}

function pickKakaoUser(info) {
  if (!info || !info.id) return null;
  const account = info.kakao_account || {};
  const kakaoProfile = account.profile || {};
  const properties = info.properties || {};
  return {
    sub: String(info.id),
    name: kakaoProfile.nickname || properties.nickname || account.profile_nickname || '',
    email: account.email || '',
    picture: kakaoProfile.profile_image_url || properties.profile_image || '',
  };
}

const USER_INFO = {
  google: { url: 'https://openidconnect.googleapis.com/v1/userinfo', pick: pickGoogleUser },
  naver: { url: 'https://openapi.naver.com/v1/nid/me', pick: pickNaverUser },
  kakao: { url: 'https://kapi.kakao.com/v2/user/me', pick: pickKakaoUser },
};

export async function oauthCallback(ctx, provider) {
  const p = String(provider || '').toLowerCase();
  if (!isProvider(p)) throw new ApiError(404, 'unknown_provider', '지원하지 않는 로그인 방식입니다.');
  const { request, env } = ctx;
  const url = new URL(request.url);
  const saved = parseStateCookie(readCookie(request, STATE_COOKIE));
  const next = saved.next;
  const conf = providerConfig(p, env);

  if (!conf.configured) return back(request, p, 'oauth_pending', next);
  if (url.searchParams.get('error')) return back(request, p, 'cancelled', next);

  const code = url.searchParams.get('code') || '';
  const state = url.searchParams.get('state') || '';
  if (!code) return back(request, p, 'missing_code', next);
  if (!state || !saved.state || state !== saved.state) return back(request, p, 'bad_state', next);

  let secret;
  let store;
  try {
    secret = secretOf(env);
    store = storeOf(env);
  } catch (e) {
    return back(request, p, 'server_unconfigured', next);
  }

  const params = p === 'naver' ? { code, state } : { code };
  const token = await exchangeToken(conf, p, request, env, params).catch(() => null);
  if (!token) return back(request, p, 'token_failed', next);

  const endpoint = USER_INFO[p];
  const info = await fetch(endpoint.url, {
    headers: { authorization: `Bearer ${token.access_token}`, accept: 'application/json' },
  }).then((res) => (res.ok ? res.json() : null)).catch(() => null);
  const picked = endpoint.pick(info);
  if (!picked) return back(request, p, 'userinfo_failed', next);

  let result;
  try {
    result = await upsertSocialUser(store, { provider: p, ...picked }, secret);
    // ADMIN_EMAILS 에 적힌 이메일로 로그인한 소셜 계정은 처음부터 관리자로 저장합니다.
    if (result.user.email && adminEmails(env).has(String(result.user.email).toLowerCase()) && result.user.role !== 'admin') {
      const updated = await setUserRole(store, result.user.id, 'admin');
      if (updated) result.user = updated;
    }
  } catch (e) {
    return back(request, p, 'signup_failed', next);
  }

  const sessionToken = await createSession(store, result.user.id, secret);
  const target = new URL(next, url.origin);
  target.searchParams.set('login', result.created ? 'joined' : 'ok');
  target.searchParams.set('provider', p);
  return redirect(target.pathname + target.search, [
    sessionCookie(SESSION_COOKIE, sessionToken, sessionMaxAge()),
    stateCookie('', 0),
  ]);
}

export function oauthLoginMessage(query) {
  const reason = String(query && query.login || '');
  const provider = String(query && query.provider || '');
  const label = (CONFIG[provider] && CONFIG[provider].label) || '소셜';
  const messages = {
    ok: `${label} 로그인으로 내 응모함을 열었습니다.`,
    joined: `${label} 계정으로 회원가입이 끝났습니다. 이제 내 응모함을 사용할 수 있어요.`,
    oauth_pending: `${label} 로그인 키가 아직 서버에 등록되지 않았습니다. 아이디·비밀번호로 로그인해 주세요.`,
    cancelled: `${label} 로그인을 취소했습니다.`,
    missing_code: `${label} 로그인 응답에 인증 코드가 없습니다.`,
    bad_state: '로그인 요청이 만료되었거나 다른 브라우저에서 시작되었습니다. 다시 시도해 주세요.',
    token_failed: `${label} 로그인 토큰을 받지 못했습니다.`,
    userinfo_failed: `${label} 계정 정보를 받지 못했습니다.`,
    signup_failed: '회원 정보를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
    server_unconfigured: '로그인 서버 설정이 아직 끝나지 않았습니다.',
  };
  return messages[reason] || '';
}

export { publicUser };
