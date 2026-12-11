// 📬 뉴스레터 구독함 — 공개 구독 폼과 관리자 구독자 목록.
// - 구독: 이메일 정규화·형식 검증·수신 동의 필수·허니팟·IP별 요청 제한을 모두 통과해야 KV에 저장합니다.
// - 해지: 구독할 때 발급한 무작위 토큰(원문은 응답에만, 저장소에는 해시만)으로 본인 확인 후 해지합니다.
// - 구독자 목록·CSV·삭제는 관리자(hijun67 또는 ADMIN_EMAILS/ADMIN_LOGIN_IDS, role=admin)만 열립니다.
//   목록은 KV에만 있고 어떤 공개 HTML·JS·비인증 API에도 담기지 않습니다.

import {
  ApiError, clientIp, guard, isSameOrigin, json, readJson,
} from './http.mjs';
import {
  hmacHex, isAdminUser, randomId, randomToken, secretOf, sessionUser, sha256Hex, storeOf, timingSafeEqual,
} from './auth.mjs';

export const NEWSLETTER_CONSENT_VERSION = '2026-12-05';
export const NEWSLETTER_CONSENT_TEXT = '이벤트 소식 이메일 수신에 동의합니다';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL_LENGTH = 254;
const SUB_PREFIX = 'nl:sub:';
const TOKEN_PREFIX = 'nl:token:';
const MAX_PER_IP = 8;
const RATE_WINDOW = 60 * 60;
const MAX_LISTED = 1000;
const SOURCES = new Set(['index', 'detail', 'about', 'mybox', 'admin']);
const LOG_PREFIX = 'nl:log:';
const BROADCAST_LOCK_KEY = 'nl:sending';
const BROADCAST_LOCK_TTL = 60; // 초 — 버튼을 두 번 눌러 같은 구독자에게 두 번 가지 않게 1분 잠금
const MAX_PER_SEND = 40; // 한 번에 읽고 보내는 구독자 수 (Workers 요청당 KV·fetch 한도 보호)
const MAX_SUBJECT = 150;
const MAX_HTML = 200 * 1024;
const MAX_TEXT = 100 * 1024;
const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const RESEND_BATCH_ENDPOINT = 'https://api.resend.com/emails/batch';
const RESEND_BATCH_SIZE = 100;
export const NEWSLETTER_FROM_DEFAULT = '이벤트픽 <admin@cones.info>';

/* ---------- 값 다듬기 ---------- */

export function normalizeEmail(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

/** 이메일 형식 검사 — 통과하면 빈 문자열, 아니면 사용자에게 보여 줄 안내. */
export function validateEmail(email) {
  const value = normalizeEmail(email);
  if (!value) return '이메일 주소를 입력해 주세요.';
  if (value.length > MAX_EMAIL_LENGTH) return '이메일 주소가 너무 깁니다.';
  if (/\s/.test(value) || !EMAIL_RE.test(value)) return '이메일 형식이 올바르지 않습니다.';
  if (value.includes('..')) return '이메일 형식이 올바르지 않습니다.';
  return '';
}

function cleanSource(value) {
  const source = String(value == null ? '' : value).trim().toLowerCase();
  return SOURCES.has(source) ? source : '';
}

export function maskEmail(email) {
  const value = String(email || '');
  const at = value.lastIndexOf('@');
  if (at < 1) return '***';
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const keep = local.slice(0, Math.min(2, local.length));
  const stars = '*'.repeat(Math.max(2, Math.min(6, Math.max(1, local.length - keep.length))));
  return `${keep}${stars}@${domain}`;
}

function assertSameOrigin(request) {
  if (!isSameOrigin(request)) throw new ApiError(403, 'forbidden_origin', '허용되지 않은 요청입니다.');
}

// 해지 확인 화면의 <form> 은 문서의 referrer 정책에 따라 `Origin: null` 을 보낼 수 있습니다.
// 그래도 교차 사이트 폼이 보내는 진짜 다른 출처는 막고, 해지 자체는 추측할 수 없는 토큰으로만 허용합니다.
function assertNotForeignOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin || origin === 'null') return;
  if (!isSameOrigin(request)) throw new ApiError(403, 'forbidden_origin', '허용되지 않은 요청입니다.');
}

/** KV 키에는 이메일 원문을 쓰지 않습니다(키 목록만으로 주소가 드러나지 않게 해시). */
async function emailKeyOf(email, secret) {
  return `nl:email:${await sha256Hex(`${secret}:email:${normalizeEmail(email)}`)}`;
}

async function tokenHashOf(token, secret) {
  return sha256Hex(`${secret}:nl-token:${String(token || '')}`);
}

function unsubscribeUrlOf(request, token) {
  const origin = new URL(request.url).origin;
  return `${origin}/api/newsletter/unsubscribe?token=${encodeURIComponent(token)}`;
}

/* ---------- 저장소 ---------- */

async function readSubscribers(store) {
  const keys = await store.list(SUB_PREFIX, MAX_LISTED);
  const rows = [];
  for (const key of keys) {
    const item = await store.get(key);
    if (!item || !item.id || !item.email) continue;
    rows.push(item);
  }
  rows.sort((a, b) => String(b.subscribedAt || '').localeCompare(String(a.subscribedAt || '')));
  return { rows, truncated: keys.length >= MAX_LISTED };
}

function countsOf(rows) {
  const counts = { total: rows.length, active: 0, unsubscribed: 0 };
  for (const row of rows) {
    if (row.status === 'unsubscribed') counts.unsubscribed += 1;
    else counts.active += 1;
  }
  return counts;
}

/** 관리자 개요(/api/admin/overview)에 넣을 구독자 수 — 목록 전체를 읽지 않고 세기만 합니다. */
export async function newsletterStats(store) {
  const keys = await store.list(SUB_PREFIX, MAX_LISTED);
  let active = 0;
  let unsubscribed = 0;
  for (const key of keys) {
    const item = await store.get(key);
    if (!item) continue;
    if (item.status === 'unsubscribed') unsubscribed += 1;
    else active += 1;
  }
  const latest = await store.get('nl:latest');
  return {
    total: active + unsubscribed,
    active,
    unsubscribed,
    latestSubscribedAt: (latest && latest.subscribedAt) || '',
    truncated: keys.length >= MAX_LISTED,
  };
}

/** 공개 응답에는 필요한 값만 담습니다(토큰 해시·IP 해시는 제외). */
function publicRow(item) {
  return {
    id: item.id,
    email: item.email,
    status: item.status === 'unsubscribed' ? 'unsubscribed' : 'active',
    subscribedAt: item.subscribedAt || '',
    unsubscribedAt: item.unsubscribedAt || '',
    source: item.source || '',
    consentVersion: item.consentVersion || '',
  };
}

/* ---------- 관리자 확인 ---------- */

async function requireAdmin(ctx) {
  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);
  const user = await sessionUser(ctx.request, store, secret);
  if (!user) throw new ApiError(401, 'unauthorized', '관리자 로그인이 필요합니다.');
  if (!isAdminUser(user, ctx.env)) throw new ApiError(403, 'forbidden', '관리자만 접근할 수 있는 화면입니다.');
  return { store, secret, user, env: ctx.env || {} };
}

/* ---------- POST /api/newsletter/subscribe ---------- */

export const subscribe = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const body = await readJson(ctx.request, 8 * 1024);

  // 허니팟: 화면에 보이지 않는 'website' 칸이 채워진 요청은 봇으로 보고 조용히 성공 응답만 돌려줍니다.
  if (String(body.website == null ? '' : body.website).trim()) {
    return json({ ok: true, accepted: true });
  }

  const email = normalizeEmail(body.email);
  const invalid = validateEmail(email);
  if (invalid) throw new ApiError(400, 'invalid_email', invalid);
  const consented = body.consent === true || body.agree === true;
  if (!consented) {
    throw new ApiError(400, 'consent_required', `${NEWSLETTER_CONSENT_TEXT}. 수신 동의에 체크해 주세요.`);
  }

  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);
  const now = new Date().toISOString();

  const ip = clientIp(ctx.request);
  const rateKey = `rl:nl:${await sha256Hex(`${secret}:ip:${ip}`)}`;
  const used = Number((await store.getText(rateKey)) || 0);
  if (used >= MAX_PER_IP) {
    throw new ApiError(429, 'too_many_requests', '구독 요청이 너무 많습니다. 한 시간 뒤 다시 시도해 주세요.');
  }

  const emailKey = await emailKeyOf(email, secret);
  const existingId = await store.getText(emailKey);
  const existing = existingId ? await store.get(`nl:sub:${existingId}`) : null;
  if (existing && existing.status !== 'unsubscribed') {
    await store.putText(rateKey, String(used + 1), { expirationTtl: RATE_WINDOW });
    return json({
      ok: true,
      alreadySubscribed: true,
      message: '이미 구독 중인 이메일입니다. 다음 소식부터 보내 드립니다.',
    }, 200);
  }

  const token = randomToken(32);
  const tokenHash = await tokenHashOf(token, secret);
  const ipHash = (await sha256Hex(`${secret}:ip:${ip}`)).slice(0, 16);
  const source = cleanSource(body.source);

  const record = existing
    ? {
      ...existing,
      status: 'active',
      unsubscribedAt: '',
      resubscribedAt: now,
      updatedAt: now,
      tokenHash,
      consentAt: now,
      consentVersion: NEWSLETTER_CONSENT_VERSION,
      source: source || existing.source || '',
      ipHash,
    }
    : {
      id: randomId('nl_'),
      email,
      status: 'active',
      subscribedAt: now,
      consentAt: now,
      consentVersion: NEWSLETTER_CONSENT_VERSION,
      source,
      tokenHash,
      ipHash,
    };
  if (!record.subscribedAt) record.subscribedAt = now;

  // 재구독이면 예전 해지 링크는 더 이상 통하지 않게 지웁니다(토큰 회전).
  if (existing && existing.tokenHash) await store.del(`${TOKEN_PREFIX}${existing.tokenHash}`);

  await store.put(`${SUB_PREFIX}${record.id}`, record);
  await store.putText(emailKey, record.id);
  await store.putText(`${TOKEN_PREFIX}${tokenHash}`, record.id);
  await store.put('nl:latest', { id: record.id, subscribedAt: record.subscribedAt });
  await store.putText(rateKey, String(used + 1), { expirationTtl: RATE_WINDOW });

  return json({
    ok: true,
    subscribed: true,
    id: record.id,
    email: record.email,
    subscribedAt: record.subscribedAt,
    resubscribed: Boolean(existing),
    unsubscribeUrl: unsubscribeUrlOf(ctx.request, token),
    message: existing
      ? '다시 구독했습니다. 다음 소식부터 보내 드립니다.'
      : '구독했습니다. 다음 소식부터 마감 임박 이벤트를 보내 드립니다.',
  }, 201);
});

/* ---------- GET·POST /api/newsletter/unsubscribe ---------- */

const PAGE_STYLE = `
  body { margin: 0; background: var(--paper); color: var(--ink); font-family: -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Malgun Gothic", "Noto Sans KR", sans-serif; line-height: 1.55; }
  .nl-page { max-width: 560px; margin: 0 auto; padding: 40px 16px 60px; }
  .nl-page .brand { display: inline-flex; align-items: center; gap: 8px; font-weight: 800; color: var(--ink); text-decoration: none; }
  .nl-page .brand-mark { display: inline-grid; place-items: center; width: 30px; height: 30px; border-radius: 10px; background: linear-gradient(135deg, var(--accent), var(--accent-2)); font-size: 16px; }
  .nl-card { margin-top: 18px; background: var(--surface); border: 1px solid var(--line); border-radius: 18px; padding: 20px; box-shadow: var(--shadow-sm); }
  .nl-card h1 { margin: 0 0 8px; font-size: 22px; letter-spacing: -.03em; }
  .nl-card p { margin: 8px 0; font-size: 13.5px; color: var(--ink-soft); }
  .nl-mail { display: inline-block; margin: 2px 0 10px; font-weight: 800; color: var(--ink); background: var(--surface-2); border: 1px dashed var(--line-strong); border-radius: 9px; padding: 4px 10px; font-size: 13px; }
  .nl-card form { margin-top: 14px; }
  .nl-card .btn { display: inline-flex; align-items: center; justify-content: center; width: 100%; border-radius: 11px; border: 1px solid var(--ink); background: var(--ink); color: var(--paper); font-weight: 750; font-size: 14px; padding: 11px 14px; cursor: pointer; }
  .nl-card .btn-ghost { margin-top: 8px; background: var(--surface); color: var(--ink-soft); border-color: var(--line-strong); text-decoration: none; }
  .nl-note { margin-top: 14px; font-size: 11.5px; color: var(--muted); }
  @media (prefers-color-scheme: dark) {
    body { background: #0c0e13; color: #f1f3f8; }
    .nl-card { background: #151923; border-color: #262c38; }
    .nl-card .btn { background: #c8ff5a; color: #14160f; border-color: #c8ff5a; }
    .nl-card .btn-ghost { background: #151923; color: #c8cdd8; border-color: #39414f; }
  }
`;

function unsubscribePageHtml({ status, title, message, email = '', token = '', form = false }) {
  const code = status === 'missing' ? 404 : 200;
  const body = form
    ? `<form method="post" action="/api/newsletter/unsubscribe">
        <input type="hidden" name="token" value="${escapeAttr(token)}" />
        <button type="submit" class="btn">구독 해지하기</button>
      </form>
      <a class="btn btn-ghost" href="/">사이트로 돌아가기</a>`
    : `<p>${message}</p><a class="btn btn-ghost" href="/">사이트로 돌아가기</a>`;
  const html = `<!doctype html>
<html lang="ko" data-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)} — 이벤트픽</title>
<meta name="robots" content="noindex, nofollow" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="stylesheet" href="/style.css" />
<style>${PAGE_STYLE}</style>
</head>
<body>
<main class="nl-page">
  <a class="brand" href="/"><span class="brand-mark" aria-hidden="true">🎯</span><span>이벤트픽</span></a>
  <section class="nl-card">
    <h1>${escapeHtml(title)}</h1>
    ${email ? `<p>대상 이메일</p><span class="nl-mail">${escapeHtml(email)}</span>` : ''}
    ${body}
    <p class="nl-note">이 화면은 이벤트픽 뉴스레터 구독 해지 전용입니다. 문의는 <a href="/privacy">개인정보처리방침</a>의 문의 창구를 이용해 주세요.</p>
  </section>
</main>
</body>
</html>`;
  return new Response(html, {
    status: code,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    },
  });
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escapeAttr(value) {
  return escapeHtml(value);
}

/* ---------- 해지 토큰 ---------- */

// 뉴스레터 발송 때는 구독자마다 다른 해지 링크가 필요합니다.
// 예전에는 무작위 토큰 원문을 저장하지 않아(해시만 보관) 나중에 다시 만들 수 없었는데,
// 이제는 구독자 id + AUTH_SECRET 로 계산하는 토큰(`nl_xxx.<hmac>`)을 써서 언제든 같은 링크를 다시 만들 수 있습니다.
// 계산값은 저장소에 아무것도 쓰지 않으므로 발송 한 번에 KV 쓰기가 늘지 않고, 예전 무작위 토큰 링크도 그대로 동작합니다.
const DERIVED_ID_RE = /^nl_[0-9a-f]{18}$/;

export async function unsubscribeTokenFor(id, secret) {
  return `${id}.${await hmacHex(secret, `nl-unsub:${id}`)}`;
}

async function lookupToken(store, secret, token) {
  const clean = String(token || '').trim();
  if (!clean || clean.length < 16 || clean.length > 400) return null;
  const dot = clean.indexOf('.');
  if (dot > 0) {
    const id = clean.slice(0, dot);
    if (!DERIVED_ID_RE.test(id)) return null;
    const expected = (await unsubscribeTokenFor(id, secret)).slice(dot + 1);
    if (!timingSafeEqual(clean.slice(dot + 1), expected)) return null;
    const item = await store.get(`${SUB_PREFIX}${id}`);
    return item || null;
  }
  const id = await store.getText(`${TOKEN_PREFIX}${await tokenHashOf(clean, secret)}`);
  if (!id) return null;
  const item = await store.get(`${SUB_PREFIX}${id}`);
  return item || null;
}

export const unsubscribe = guard(async (ctx) => {
  const method = String(ctx.request.method || 'GET').toUpperCase();
  const url = new URL(ctx.request.url);
  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);

  if (method === 'GET') {
    const wantsJson = String(url.searchParams.get('format') || '').toLowerCase() === 'json';
    const token = String(url.searchParams.get('token') || '').trim();
    if (!token) {
      if (wantsJson) throw new ApiError(400, 'missing_token', '해지 링크에 토큰이 없습니다.');
      return unsubscribePageHtml({
        status: 'missing', title: '해지 링크가 올바르지 않습니다',
        message: '메일의 해지 링크를 그대로 다시 열어 주세요.',
      });
    }
    const item = await lookupToken(store, secret, token);
    if (!item) {
      if (wantsJson) throw new ApiError(404, 'invalid_token', '이미 해지되었거나 링크가 만료되었습니다.');
      return unsubscribePageHtml({
        status: 'missing', title: '이미 해지되었거나 링크가 만료되었습니다',
        message: '구독 중인 주소라면 사이트 아래 구독 폼에서 다시 신청할 수 있습니다.',
      });
    }
    if (wantsJson) {
      return json({
        ok: true,
        state: item.status === 'unsubscribed' ? 'unsubscribed' : 'active',
        email: maskEmail(item.email),
        subscribedAt: item.subscribedAt || '',
        unsubscribedAt: item.unsubscribedAt || '',
      });
    }
    if (item.status === 'unsubscribed') {
      return unsubscribePageHtml({
        status: 'already', title: '이미 구독을 해지한 이메일입니다',
        message: '이 주소로는 더 이상 이벤트 소식을 보내지 않습니다. 다시 받고 싶으면 사이트의 구독 폼을 이용해 주세요.',
        email: maskEmail(item.email),
      });
    }
    return unsubscribePageHtml({
      status: 'confirm', title: '뉴스레터 구독을 해지할까요?',
      message: `이 주소로 보내던 마감 임박 이벤트·새 경품 소식을 그만 보내 드립니다.`,
      email: maskEmail(item.email), token, form: true,
    });
  }

  if (method === 'POST') {
    assertNotForeignOrigin(ctx.request);
    const type = String(ctx.request.headers.get('content-type') || '').toLowerCase();
    const isJson = type.includes('application/json');
    let token = '';
    if (isJson) {
      const body = await readJson(ctx.request, 4 * 1024);
      token = String(body.token || '');
    } else {
      const text = await ctx.request.text();
      token = String(new URLSearchParams(text).get('token') || '');
    }
    const item = await lookupToken(store, secret, token);
    if (!item) {
      if (isJson) throw new ApiError(404, 'invalid_token', '이미 해지되었거나 링크가 만료되었습니다.');
      return unsubscribePageHtml({
        status: 'missing', title: '이미 해지되었거나 링크가 만료되었습니다',
        message: '구독 중인 주소라면 사이트의 구독 폼에서 다시 신청할 수 있습니다.',
      });
    }
    if (item.status === 'unsubscribed') {
      if (isJson) return json({ ok: true, alreadyUnsubscribed: true, message: '이미 해지된 구독입니다.' });
      return unsubscribePageHtml({
        status: 'already', title: '이미 구독을 해지한 이메일입니다',
        message: '이 주소로는 더 이상 이벤트 소식을 보내지 않습니다.',
        email: maskEmail(item.email),
      });
    }
    const now = new Date().toISOString();
    const next = { ...item, status: 'unsubscribed', unsubscribedAt: now, updatedAt: now };
    await store.put(`${SUB_PREFIX}${item.id}`, next);
    if (isJson) {
      return json({
        ok: true,
        unsubscribed: true,
        id: next.id,
        email: maskEmail(next.email),
        unsubscribedAt: now,
        message: '구독을 해지했습니다. 이 주소로는 더 이상 이벤트 소식을 보내지 않습니다.',
      });
    }
    return unsubscribePageHtml({
      status: 'done', title: '구독을 해지했습니다',
      message: '이 주소로는 더 이상 이벤트 소식을 보내지 않습니다. 다시 받고 싶으면 사이트의 구독 폼을 이용해 주세요.',
      email: maskEmail(next.email),
    });
  }

  throw new ApiError(405, 'method_not_allowed', '지원하지 않는 요청입니다.');
});

/* ---------- GET /api/admin/newsletter/subscribers (?format=csv) ---------- */

export const adminNewsletterSubscribers = guard(async (ctx) => {
  const { store } = await requireAdmin(ctx);
  const { rows, truncated } = await readSubscribers(store);
  const counts = countsOf(rows);
  const url = new URL(ctx.request.url);
  const format = String(url.searchParams.get('format') || '').toLowerCase();

  if (format === 'csv') {
    const header = ['이메일', '상태', '구독일시', '해지일시', '유입'];
    const csvCell = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
    const lines = [header.map(csvCell).join(',')];
    for (const row of rows) {
      lines.push([
        row.email,
        row.status === 'unsubscribed' ? '해지' : '구독중',
        row.subscribedAt || '',
        row.unsubscribedAt || '',
        row.source || '',
      ].map(csvCell).join(','));
    }
    const today = new Date().toISOString().slice(0, 10);
    return new Response(`\uFEFF${lines.join('\r\n')}\r\n`, {
      status: 200,
      headers: {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="event-pick-newsletter-${today}.csv"`,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  return json({
    ok: true,
    count: rows.length,
    counts,
    truncated,
    consentVersion: NEWSLETTER_CONSENT_VERSION,
    items: rows.map(publicRow),
  });
});

/* ---------- DELETE /api/admin/newsletter/subscribers?id= ---------- */

export const adminNewsletterDelete = guard(async (ctx) => {
  const { store, secret } = await requireAdmin(ctx);
  assertSameOrigin(ctx.request);
  const url = new URL(ctx.request.url);
  const id = String(url.searchParams.get('id') || '').trim();
  if (!id || id.length > 64) throw new ApiError(400, 'missing_id', '삭제할 구독자를 지정해 주세요.');
  const item = await store.get(`${SUB_PREFIX}${id}`);
  if (!item) throw new ApiError(404, 'not_found', '구독자를 찾을 수 없습니다.');
  await store.del(`${SUB_PREFIX}${id}`);
  if (item.email) await store.del(await emailKeyOf(item.email, secret));
  if (item.tokenHash) await store.del(`${TOKEN_PREFIX}${item.tokenHash}`);
  const latest = await store.get('nl:latest');
  if (latest && latest.id === id) await store.del('nl:latest');
  return json({ ok: true, id, email: item.email });
});

/* =====================================================================
   📮 뉴스레터 발송 (관리자)
   - 발송 수단은 Cloudflare Pages 환경변수로만 켜집니다.
     · RESEND_API_KEY           → Resend API (api.resend.com)
     · NEWSLETTER_WEBHOOK_URL   → 직접 만든 웹훅(Google Apps Script 웹앱 등)에 JSON POST
     · NEWSLETTER_FROM          → 보내는 사람 (기본: 이벤트픽 <admin@cones.info>)
     · NEWSLETTER_WEBHOOK_TOKEN → (선택) 웹훅이 검사할 공유 토큰
   - 키가 없으면 '보낸 척'하지 않습니다. 409 not_configured 로 돌려주고 화면에는 준비 상태 배지를 띄웁니다.
   - 보낸 결과는 KV(nl:log:<시각>:<id>)에 남기고, 이메일 원문 목록은 가린 주소만 저장합니다.
   ===================================================================== */

/** 발송 수단 확인 — 비밀 값은 돌려주는 객체 안에만 두고 화면 응답에는 넣지 않습니다. */
export function newsletterProviderOf(env = {}) {
  const resendKey = String((env && env.RESEND_API_KEY) || '').trim();
  const webhookUrl = String((env && env.NEWSLETTER_WEBHOOK_URL) || '').trim();
  const from = String((env && env.NEWSLETTER_FROM) || '').trim() || NEWSLETTER_FROM_DEFAULT;
  const token = String((env && env.NEWSLETTER_WEBHOOK_TOKEN) || '').trim();
  if (resendKey) {
    return { ready: true, provider: 'resend', providerLabel: 'Resend API', from, resendKey, webhookUrl: '', token };
  }
  if (/^https:\/\/\S+$/i.test(webhookUrl)) {
    return { ready: true, provider: 'webhook', providerLabel: '웹훅(Apps Script 등)', from, resendKey: '', webhookUrl, token };
  }
  return { ready: false, provider: 'none', providerLabel: '발송 수단 없음', from, resendKey: '', webhookUrl: '', token };
}

/** 화면·응답에 쓰는 공개 상태(비밀 값 없음). */
export function newsletterStatusOf(env = {}) {
  const p = newsletterProviderOf(env);
  return {
    ready: p.ready,
    provider: p.provider,
    providerLabel: p.providerLabel,
    from: p.from,
    resendConfigured: Boolean(p.resendKey),
    webhookConfigured: Boolean(p.webhookUrl),
    maxPerSend: MAX_PER_SEND,
    setup: p.ready ? [] : [
      { name: 'RESEND_API_KEY', hint: 'Resend(resend.com)에서 API 키를 만들어 넣으면 실제 발송이 켜집니다. 무료 월 3,000통·하루 100통, 보내는 도메인(cones.info) 인증 필요.' },
      { name: 'NEWSLETTER_WEBHOOK_URL', hint: '또는 Google Apps Script 웹앱 같은 https 웹훅 주소를 넣으면, 그 웹훅이 {from, messages:[{to,subject,html,text,unsubscribeUrl}]} 를 받아 메일을 보냅니다.' },
      { name: 'NEWSLETTER_FROM', hint: `보내는 사람 표시 (기본값 ${NEWSLETTER_FROM_DEFAULT}).` },
    ],
  };
}

function siteOriginOf(request) {
  return new URL(request.url).origin;
}

function unsubscribeUrlFor(request, token) {
  return `${siteOriginOf(request)}/api/newsletter/unsubscribe?token=${encodeURIComponent(token)}`;
}

/** 받는 사람마다 다른 해지 링크를 넣은 푸터를 붙입니다(수신자가 늘 같은 링크를 갖지 않게). */
function withFooter(html, unsubscribeUrl) {
  return `${html}
<div style="max-width:600px;margin:0 auto;padding:18px 12px 4px;border-top:1px solid #e6e4dd;font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic','Noto Sans KR',sans-serif;">
  <p style="margin:0 0 6px;font-size:11px;line-height:1.7;color:#8b909a;">이 메일은 이벤트픽(event.cones.info) 뉴스레터를 <b>직접 구독 신청</b>한 주소로 보냈습니다. 더 받고 싶지 않으시면 <a href="${unsubscribeUrl}" style="color:#5f6570;">구독 해지</a>를 눌러 주세요.</p>
</div>`;
}

function withTextFooter(text, unsubscribeUrl) {
  return `${text}\n\n---\n이 메일은 이벤트픽(event.cones.info) 뉴스레터를 직접 구독 신청한 주소로 보냈습니다.\n구독 해지: ${unsubscribeUrl}\n`;
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h1|h2|h3|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .split('\n').map((line) => line.replace(/[ \t]{2,}/g, ' ').trim()).filter(Boolean).join('\n');
}

/** Resend 발송(1통이면 /emails, 여러 통이면 /emails/batch 100통씩). */
async function deliverViaResend(p, messages) {
  let sent = 0;
  const errors = [];
  for (let i = 0; i < messages.length; i += RESEND_BATCH_SIZE) {
    const chunk = messages.slice(i, i + RESEND_BATCH_SIZE);
    const single = chunk.length === 1 && messages.length === 1;
    const payload = chunk.map((m) => ({
      from: p.from,
      to: [m.to],
      subject: m.subject,
      html: m.html,
      text: m.text,
      headers: m.unsubscribeUrl ? { 'List-Unsubscribe': `<${m.unsubscribeUrl}>` } : undefined,
    }));
    let res;
    try {
      res = await fetch(single ? RESEND_ENDPOINT : RESEND_BATCH_ENDPOINT, {
        method: 'POST',
        headers: { authorization: `Bearer ${p.resendKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(single ? payload[0] : payload),
      });
    } catch (err) {
      errors.push(`Resend 연결 실패: ${String((err && err.message) || err).slice(0, 160)}`);
      break;
    }
    let body = null;
    try { body = await res.json(); } catch (e) { body = null; }
    if (!res.ok) {
      errors.push(`Resend ${res.status}: ${String((body && (body.message || body.error)) || '발송 실패').slice(0, 200)}`);
      break;
    }
    if (single) sent += 1;
    else sent += Array.isArray(body && body.data) ? body.data.length : chunk.length;
  }
  return { sent, failed: messages.length - sent, errors };
}

/** 웹훅 발송 — 한 번의 POST로 묶어 보냅니다(Apps Script 등이 messages 배열을 돌며 발송). */
async function deliverViaWebhook(p, messages, meta) {
  const errors = [];
  let sent = 0;
  let res;
  try {
    res = await fetch(p.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        from: p.from,
        token: p.token,
        kind: meta.mode,
        subject: meta.subject,
        site: meta.site,
        messages: messages.map((m) => ({
          to: m.to, subject: m.subject, html: m.html, text: m.text, unsubscribeUrl: m.unsubscribeUrl || '',
        })),
      }),
    });
  } catch (err) {
    errors.push(`웹훅 연결 실패: ${String((err && err.message) || err).slice(0, 160)}`);
    return { sent: 0, failed: messages.length, errors };
  }
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  if (!res.ok) {
    errors.push(`웹훅 ${res.status}: ${String((body && (body.message || body.error)) || '발송 실패').slice(0, 200)}`);
    return { sent: 0, failed: messages.length, errors };
  }
  const reported = Number(body && (body.sent == null ? body.count : body.sent));
  sent = Number.isFinite(reported) && reported >= 0 ? Math.min(messages.length, reported) : messages.length;
  return { sent, failed: messages.length - sent, errors };
}

/* ---------- 발송 이력 ---------- */

function logKeyOf(record) {
  return `${LOG_PREFIX}${record.at}:${record.id}`;
}

async function writeLog(store, record) {
  await store.put(logKeyOf(record), record);
}

export async function readNewsletterLogs(store, limit = 10) {
  const keys = await store.list(LOG_PREFIX, 60);
  keys.sort().reverse();
  const rows = [];
  for (const key of keys.slice(0, Math.max(1, Math.min(limit, 20)))) {
    const item = await store.get(key);
    if (item && item.id) rows.push(item);
  }
  return rows;
}

/** 화면에 보여 줄 발송 이력 — 본문은 넣지 않고 결과 요약만 돌려줍니다. */
function publicLog(record) {
  return {
    id: record.id,
    at: record.at,
    mode: record.mode,
    subject: record.subject,
    provider: record.provider,
    from: record.from || '',
    total: Number(record.total || 0),
    sent: Number(record.sent || 0),
    failed: Number(record.failed || 0),
    skipped: Number(record.skipped || 0),
    remaining: Number(record.remaining || 0),
    recipients: Array.isArray(record.recipients) ? record.recipients : [],
    errors: Array.isArray(record.errors) ? record.errors : [],
    by: record.by || '',
    durationMs: Number(record.durationMs || 0),
  };
}

/* ---------- GET /api/admin/newsletter/status ---------- */

export const adminNewsletterStatus = guard(async (ctx) => {
  const { store, user, env } = await requireAdmin(ctx);
  const status = newsletterStatusOf(env);
  const stats = await newsletterStats(store);
  const logs = await readNewsletterLogs(store, 5);
  return json({
    ok: true,
    provider: status,
    subscribers: stats,
    lastLog: logs.length ? publicLog(logs[0]) : null,
    testEmail: normalizeEmail(user.email || (env && env.NEWSLETTER_TEST_TO) || ''),
    serverTime: new Date().toISOString(),
  });
});

/* ---------- GET /api/admin/newsletter/logs ---------- */

export const adminNewsletterLogs = guard(async (ctx) => {
  const { store } = await requireAdmin(ctx);
  const rows = await readNewsletterLogs(store, 20);
  return json({ ok: true, count: rows.length, items: rows.map(publicLog) });
});

/* ---------- POST /api/admin/newsletter/send ---------- */

export const adminNewsletterSend = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const { store, secret, user, env } = await requireAdmin(ctx);
  const body = await readJson(ctx.request, 320 * 1024);

  const mode = String(body.mode || '').trim().toLowerCase();
  if (mode !== 'test' && mode !== 'broadcast') {
    throw new ApiError(400, 'invalid_mode', "mode 는 'test'(내게 테스트) 또는 'broadcast'(전체 구독자)여야 합니다.");
  }
  const subject = String(body.subject == null ? '' : body.subject).trim();
  if (!subject) throw new ApiError(400, 'missing_subject', '메일 제목을 입력해 주세요.');
  if (subject.length > MAX_SUBJECT) throw new ApiError(400, 'subject_too_long', `제목은 ${MAX_SUBJECT}자까지입니다.`);
  const htmlIn = String(body.html == null ? '' : body.html);
  const textIn = String(body.text == null ? '' : body.text);
  if (!htmlIn.trim() && !textIn.trim()) throw new ApiError(400, 'empty_body', '본문을 입력해 주세요.');
  if (htmlIn.length > MAX_HTML) throw new ApiError(413, 'html_too_large', 'HTML 본문이 너무 큽니다(200KB까지).');
  if (textIn.length > MAX_TEXT) throw new ApiError(413, 'text_too_large', '텍스트 본문이 너무 큽니다(100KB까지).');

  const provider = newsletterProviderOf(env);
  if (!provider.ready) {
    throw new ApiError(409, 'not_configured',
      '발송 키가 아직 없습니다. Cloudflare Pages 환경변수에 RESEND_API_KEY 또는 NEWSLETTER_WEBHOOK_URL 을 넣으면 바로 켜집니다. 그전에는 미리보기·초안·이메일 목록 복사로 쓸 수 있습니다.',
      { provider: newsletterStatusOf(env) });
  }

  const started = Date.now();
  const at = new Date().toISOString();
  const site = siteOriginOf(ctx.request);
  const baseHtml = htmlIn.trim() || `<div style="font-family:sans-serif;font-size:14px;line-height:1.7;white-space:pre-wrap;">${textIn.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</div>`;
  const baseText = textIn.trim() || htmlToText(baseHtml);
  const adminLabel = `${user.name || user.loginId}(${user.loginId})`;

  let result;
  let extra = {};

  if (mode === 'test') {
    const to = normalizeEmail(body.to) || normalizeEmail(user.email) || normalizeEmail((env && env.NEWSLETTER_TEST_TO) || '');
    const invalid = validateEmail(to);
    if (invalid) {
      throw new ApiError(400, 'invalid_test_email', '테스트 받을 이메일 주소를 확인해 주세요. 관리자 계정에 이메일이 없으면 직접 입력해야 합니다.');
    }
    const note = `<div style="max-width:600px;margin:0 auto;padding:10px 12px;background:#fff7d6;border:1px solid #ecd98a;border-radius:10px;font-family:sans-serif;font-size:12px;color:#6b5a12;">테스트 발송입니다. 실제 구독자에게는 아직 보내지 않았습니다.</div>`;
    const messages = [{
      to,
      subject: `[테스트] ${subject}`,
      html: `${note}\n${baseHtml}`,
      text: `[테스트 발송 — 실제 구독자에게는 보내지 않았습니다]\n\n${baseText}`,
      unsubscribeUrl: '',
    }];
    result = provider.provider === 'resend'
      ? await deliverViaResend(provider, messages)
      : await deliverViaWebhook(provider, messages, { mode, subject, site });
    extra = { to };
  } else {
    const lock = await store.getText(BROADCAST_LOCK_KEY);
    if (lock) {
      throw new ApiError(429, 'send_in_progress', '방금 발송을 시작했습니다. 1분 뒤에 다시 눌러 주세요(같은 사람에게 두 번 보내지 않도록 잠시 잠급니다).');
    }
    const offset = Math.max(0, Math.floor(Number(body.offset) || 0));
    const keys = (await store.list(SUB_PREFIX, 5000)).sort();
    const total = keys.length;
    if (!total) throw new ApiError(400, 'no_subscribers', '구독자가 없습니다. 사이트의 구독 폼으로 받은 이메일이 있어야 보낼 수 있습니다.');
    if (offset >= total) throw new ApiError(400, 'offset_out_of_range', '이미 모든 구독자에게 보냈습니다(offset 이 목록 범위를 벗어났습니다).');

    await store.putText(BROADCAST_LOCK_KEY, at, { expirationTtl: BROADCAST_LOCK_TTL });
    const slice = keys.slice(offset, offset + MAX_PER_SEND);
    const messages = [];
    const recipients = [];
    let skipped = 0;
    for (const key of slice) {
      const item = await store.get(key);
      if (!item || !item.id || !item.email) { skipped += 1; continue; }
      if (item.status === 'unsubscribed') { skipped += 1; continue; }
      const token = await unsubscribeTokenFor(item.id, secret);
      const unsubscribeUrl = unsubscribeUrlFor(ctx.request, token);
      messages.push({
        to: item.email,
        subject,
        html: withFooter(baseHtml, unsubscribeUrl),
        text: withTextFooter(baseText, unsubscribeUrl),
        unsubscribeUrl,
      });
      recipients.push(maskEmail(item.email));
    }
    if (!messages.length) {
      await store.del(BROADCAST_LOCK_KEY);
      throw new ApiError(400, 'no_recipients', '이 구간에는 보낼 구독자가 없습니다(모두 해지 상태).');
    }
    result = provider.provider === 'resend'
      ? await deliverViaResend(provider, messages)
      : await deliverViaWebhook(provider, messages, { mode, subject, site });
    const nextOffset = offset + slice.length;
    extra = { total, offset, nextOffset, remaining: Math.max(0, total - nextOffset), skipped };
  }

  const record = {
    id: randomId('nl_s_'),
    at,
    mode,
    subject,
    provider: provider.provider,
    from: provider.from,
    total: mode === 'test' ? 1 : Number(extra.total || 0),
    sent: result.sent,
    failed: result.failed,
    skipped: Number(extra.skipped || 0),
    remaining: Number(extra.remaining || 0),
    recipients: extra.to ? [maskEmail(extra.to)] : (extra.recipients || []),
    errors: result.errors.slice(0, 3),
    by: adminLabel,
    durationMs: Date.now() - started,
  };
  if (mode === 'broadcast') await store.del(BROADCAST_LOCK_KEY);
  await writeLog(store, record);

  const ok = result.failed === 0 && result.sent > 0;
  if (!ok && result.sent === 0) {
    throw new ApiError(502, 'send_failed',
      `발송에 실패했습니다. ${record.errors[0] || '발송 서비스 응답을 확인해 주세요.'}`,
      { log: publicLog(record), provider: newsletterStatusOf(env) });
  }
  return json({
    ok,
    sent: result.sent,
    failed: result.failed,
    mode,
    to: extra.to || undefined,
    total: record.total,
    nextOffset: extra.nextOffset,
    remaining: record.remaining,
    skipped: record.skipped,
    errors: record.errors,
    log: publicLog(record),
    message: mode === 'test'
      ? `테스트 메일을 ${extra.to} 로 보냈습니다.`
      : `${result.sent}명에게 보냈습니다${record.remaining ? ` · 남은 ${record.remaining}명은 '이어서 보내기'로 보내 주세요` : ''}${result.failed ? ` · 실패 ${result.failed}명` : ''}.`,
  }, ok ? 200 : 502);
});
