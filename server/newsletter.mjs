// 📬 뉴스레터 구독함 — 공개 구독 폼과 관리자 구독자 목록.
// - 구독: 이메일 정규화·형식 검증·수신 동의 필수·허니팟·IP별 요청 제한을 모두 통과해야 KV에 저장합니다.
// - 해지: 구독할 때 발급한 무작위 토큰(원문은 응답에만, 저장소에는 해시만)으로 본인 확인 후 해지합니다.
// - 구독자 목록·CSV·삭제는 관리자(hijun67 또는 ADMIN_EMAILS/ADMIN_LOGIN_IDS, role=admin)만 열립니다.
//   목록은 KV에만 있고 어떤 공개 HTML·JS·비인증 API에도 담기지 않습니다.

import {
  ApiError, clientIp, guard, isSameOrigin, json, readJson,
} from './http.mjs';
import {
  isAdminUser, randomId, randomToken, secretOf, sessionUser, sha256Hex, storeOf,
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
  return { store, secret, user };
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

async function lookupToken(store, secret, token) {
  const clean = String(token || '').trim();
  if (!clean || clean.length < 16 || clean.length > 200) return null;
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
