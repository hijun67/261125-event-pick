// 관리자 화면 API — /api/admin/*
// - 로그인하지 않으면 401, 로그인했지만 관리자가 아니면 403.
// - 회원 목록·전체 응모 현황·증빙 이미지·광고/회원제 설정은 관리자에게만 열립니다.
// - 이 파일은 다른 회원의 개인 응모 내역을 읽는 유일한 통로이므로, 모든 핸들러가 requireAdmin 을 먼저 통과합니다.

import {
  ApiError, guard, isSameOrigin, json, readJson,
} from './http.mjs';
import {
  isAdminUser, publicUser, secretOf, sessionUser, setUserRole, storeOf,
} from './auth.mjs';
import { getForUser, imageForUser, listForUser, MAX_IMAGE_BYTES } from './submissions.mjs';
import { providerStatus } from './oauth.mjs';
import { newsletterStats } from './newsletter.mjs';

export const SETTINGS_KEY = 'settings:site';
export const ADSENSE_CLIENT = 'ca-pub-9904013117542370';
export const MEMBERSHIP_MODES = ['free'];

export const DEFAULT_SETTINGS = {
  adsEnabled: true,
  membershipMode: 'free',
  adSlots: { top: '', mid: '', detail: '' },
  updatedAt: '',
  updatedBy: '',
};

const MAX_LISTED = 1000;

function adminError(status, code, message) {
  return new ApiError(status, code, message);
}

function assertSameOrigin(request) {
  if (!isSameOrigin(request)) throw new ApiError(403, 'forbidden_origin', '허용되지 않은 요청입니다.');
}

export async function requireAdmin(ctx) {
  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);
  const user = await sessionUser(ctx.request, store, secret);
  if (!user) throw adminError(401, 'unauthorized', '관리자 로그인이 필요합니다.');
  if (!isAdminUser(user, ctx.env)) throw adminError(403, 'forbidden', '관리자만 접근할 수 있는 화면입니다.');
  return { store, secret, user, env: ctx.env };
}

/* ---------- 설정 ---------- */

function cleanSlot(value) {
  const raw = String(value == null ? '' : value).trim();
  return /^\d{6,20}$/.test(raw) ? raw : '';
}

export async function readSettings(store) {
  const saved = await store.get(SETTINGS_KEY);
  const base = saved && typeof saved === 'object' ? saved : {};
  const slots = base.adSlots && typeof base.adSlots === 'object' ? base.adSlots : {};
  return {
    ...DEFAULT_SETTINGS,
    ...base,
    adsEnabled: base.adsEnabled !== false,
    membershipMode: MEMBERSHIP_MODES.includes(base.membershipMode) ? base.membershipMode : 'free',
    adSlots: {
      top: cleanSlot(slots.top),
      mid: cleanSlot(slots.mid),
      detail: cleanSlot(slots.detail),
    },
  };
}

/* ---------- 회원·응모 모으기 ---------- */

function isPrimaryAdmin(user, env) {
  return isAdminUser(user, env) && user.role !== 'admin';
}

async function collectUsers(store, env) {
  const keys = await store.list('user:', MAX_LISTED);
  const rows = [];
  let truncated = false;
  for (const key of keys) {
    const user = await store.get(key);
    if (!user || !user.id) continue;
    const index = await store.get(`subs:${user.id}`);
    rows.push({
      id: user.id,
      loginId: user.loginId,
      name: user.name || user.loginId,
      email: user.email || '',
      provider: user.provider || 'local',
      role: isAdminUser(user, env) ? 'admin' : 'member',
      roleSource: user.role === 'admin' ? 'assigned' : isPrimaryAdmin(user, env) ? 'owner' : '',
      submissions: Array.isArray(index) ? index.length : 0,
      createdAt: user.createdAt || '',
      updatedAt: user.updatedAt || '',
    });
  }
  rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  if (keys.length >= MAX_LISTED) truncated = true;
  return { rows, truncated };
}

async function collectSubmissions(store, users, onlyUserId) {
  const rows = [];
  let images = 0;
  let truncated = false;
  const targets = onlyUserId ? users.filter((u) => u.id === onlyUserId) : users;
  for (const owner of targets) {
    const items = await listForUser(store, owner.id);
    for (const item of items) {
      images += (item.images || []).length;
      rows.push({
        id: item.id,
        userId: owner.id,
        ownerName: owner.name,
        ownerLoginId: owner.loginId,
        ownerProvider: owner.provider,
        eventName: item.eventName,
        organizer: item.organizer || '',
        appliedAt: item.appliedAt || '',
        status: item.status || '',
        announceDate: item.announceDate || '',
        url: item.url || '',
        answer: item.answer || '',
        memo: item.memo || '',
        images: (item.images || []).map((img, i) => ({ i, name: img.name || '', type: img.type || '', size: img.size || 0 })),
        createdAt: item.createdAt || '',
        updatedAt: item.updatedAt || '',
      });
      if (rows.length >= 500) { truncated = true; break; }
    }
    if (rows.length >= 500) { truncated = true; break; }
  }
  return { rows, images, truncated };
}

function statusCounts(rows) {
  const counts = { 응모완료: 0, 발표대기: 0, 당첨: 0, 미당첨: 0 };
  for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;
  return counts;
}

/* ---------- /api/admin/overview ---------- */

export const adminOverview = guard(async (ctx) => {
  const { store, user, env } = await requireAdmin(ctx);
  const [{ rows: members, truncated: membersTruncated }, settings, newsletter] = await Promise.all([
    collectUsers(store, env),
    readSettings(store),
    newsletterStats(store),
  ]);
  const submissions = await collectSubmissions(store, members, null);
  const contacts = (await store.get('contacts:index')) || [];
  const providers = providerStatus(env);

  return json({
    ok: true,
    admin: publicUser(user, env),
    stats: {
      members: members.length,
      admins: members.filter((m) => m.role === 'admin').length,
      passwordMembers: members.filter((m) => m.provider === 'local').length,
      socialMembers: members.filter((m) => m.provider !== 'local').length,
      submissions: submissions.rows.length,
      images: submissions.images,
      contacts: Array.isArray(contacts) ? contacts.length : 0,
      subscribers: newsletter.active,
      dailyNewMembers: members.filter((m) => String(m.createdAt).slice(0, 10) === new Date().toISOString().slice(0, 10)).length,
    },
    statusCounts: statusCounts(submissions.rows),
    newsletter,
    providers,
    ads: { client: ADSENSE_CLIENT, enabled: settings.adsEnabled, slots: settings.adSlots },
    membership: { mode: settings.membershipMode, updatedAt: settings.updatedAt },
    recent: submissions.rows.slice(0, 12).map(({ answer, memo, ...rest }) => rest),
    truncated: { members: membersTruncated, submissions: submissions.truncated },
  });
});

/* ---------- /api/admin/members ---------- */

export const adminMembers = guard(async (ctx) => {
  const { store, env } = await requireAdmin(ctx);
  const { rows, truncated } = await collectUsers(store, env);
  return json({ ok: true, count: rows.length, truncated, members: rows });
});

/* ---------- /api/admin/submissions ---------- */

export const adminSubmissions = guard(async (ctx) => {
  const { store, env } = await requireAdmin(ctx);
  const url = new URL(ctx.request.url);
  const onlyUserId = String(url.searchParams.get('userId') || '').trim() || null;
  const { rows: members } = await collectUsers(store, env);
  if (onlyUserId && !members.some((m) => m.id === onlyUserId)) {
    throw adminError(404, 'not_found', '회원을 찾을 수 없습니다.');
  }
  const { rows, truncated } = await collectSubmissions(store, members, onlyUserId);
  rows.sort((a, b) => String(b.appliedAt).localeCompare(String(a.appliedAt)));
  return json({
    ok: true,
    count: rows.length,
    truncated,
    counts: statusCounts(rows),
    items: rows.map(({ answer, memo, ...rest }) => ({ ...rest, hasAnswer: Boolean(answer), hasMemo: Boolean(memo) })),
  });
});

/* ---------- /api/admin/submission (한 건 상세: 답변·메모 포함) ---------- */

export const adminSubmission = guard(async (ctx) => {
  const { store } = await requireAdmin(ctx);
  const url = new URL(ctx.request.url);
  const userId = String(url.searchParams.get('userId') || '').trim();
  const id = String(url.searchParams.get('id') || '').trim();
  if (!userId || !id) throw adminError(400, 'missing_target', '회원과 응모 번호를 지정해 주세요.');
  const sub = await getForUser(store, userId, id);
  if (!sub) throw adminError(404, 'not_found', '응모 내역을 찾을 수 없습니다.');
  return json({ ok: true, item: { ...sub, imageCount: (sub.images || []).length } });
});

/* ---------- /api/admin/image?userId=&id=&idx= ---------- */

export const adminImage = guard(async (ctx) => {
  const { store } = await requireAdmin(ctx);
  const url = new URL(ctx.request.url);
  const userId = String(url.searchParams.get('userId') || '').trim();
  const id = String(url.searchParams.get('id') || '').trim();
  const idx = Number(url.searchParams.get('idx') || '0');
  if (!userId || !id) throw adminError(400, 'missing_target', '회원과 응모 번호를 지정해 주세요.');
  if (!Number.isInteger(idx) || idx < 0) throw adminError(400, 'invalid_image', '이미지 번호가 올바르지 않습니다.');
  const image = await imageForUser(store, userId, id, idx);
  if (!image) throw adminError(404, 'not_found', '이미지를 찾을 수 없습니다.');
  const { base64ToBytes } = await import('./auth.mjs');
  const bytes = base64ToBytes(image.data);
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw adminError(413, 'too_large', '이미지가 너무 큽니다.');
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

/* ---------- /api/admin/settings (GET·POST) ---------- */

export const adminSettings = guard(async (ctx) => {
  const { store, user } = await requireAdmin(ctx);
  if (ctx.request.method.toUpperCase() === 'GET') {
    const settings = await readSettings(store);
    return json({ ok: true, client: ADSENSE_CLIENT, settings });
  }
  assertSameOrigin(ctx.request);
  const body = await readJson(ctx.request, 16 * 1024);
  const current = await readSettings(store);
  const next = { ...current };
  if (body.adsEnabled !== undefined) next.adsEnabled = Boolean(body.adsEnabled);
  if (body.adSlots && typeof body.adSlots === 'object') {
    next.adSlots = {
      top: cleanSlot(body.adSlots.top !== undefined ? body.adSlots.top : current.adSlots.top),
      mid: cleanSlot(body.adSlots.mid !== undefined ? body.adSlots.mid : current.adSlots.mid),
      detail: cleanSlot(body.adSlots.detail !== undefined ? body.adSlots.detail : current.adSlots.detail),
    };
  }
  next.updatedAt = new Date().toISOString();
  next.updatedBy = user.loginId;
  await store.put(SETTINGS_KEY, next);
  return json({ ok: true, client: ADSENSE_CLIENT, settings: await readSettings(store) });
});

/* ---------- /api/admin/role (POST) ---------- */

export const adminRole = guard(async (ctx) => {
  const { store, user, env } = await requireAdmin(ctx);
  assertSameOrigin(ctx.request);
  const body = await readJson(ctx.request, 8 * 1024);
  const userId = String(body.userId || '').trim();
  const role = String(body.role || '').trim();
  if (!userId || !['admin', 'member'].includes(role)) throw adminError(400, 'invalid_role', '회원과 권한(admin·member)을 지정해 주세요.');
  const target = await store.get(`user:${userId}`);
  if (!target) throw adminError(404, 'not_found', '회원을 찾을 수 없습니다.');
  if (isPrimaryAdmin(target, env)) {
    throw adminError(400, 'owner_account', '사이트 주인 계정(hijun67)의 관리자 권한은 해제할 수 없습니다.');
  }
  if (target.id === user.id && role !== 'admin') {
    throw adminError(400, 'self_demote', '본인의 관리자 권한은 다른 관리자가 해제해야 합니다.');
  }
  const updated = await setUserRole(store, userId, role);
  return json({ ok: true, member: { id: updated.id, name: updated.name, loginId: updated.loginId, role: role } });
});

/* ---------- /api/admin/contacts ---------- */

export const adminContacts = guard(async (ctx) => {
  const { store } = await requireAdmin(ctx);
  const ids = (await store.get('contacts:index')) || [];
  const items = [];
  for (const id of (Array.isArray(ids) ? ids : []).slice(0, 200)) {
    const item = await store.get(`contact:${id}`);
    if (item) items.push(item);
  }
  return json({ ok: true, count: items.length, items });
});

/* ---------- /api/site/settings (공개) ---------- */

export const siteSettings = guard(async (ctx) => {
  const store = storeOf(ctx.env);
  const settings = await readSettings(store);
  return json({
    ok: true,
    adsEnabled: settings.adsEnabled,
    adSlots: settings.adSlots,
    client: ADSENSE_CLIENT,
  });
});

/* ---------- /api/contact (문의 접수) ---------- */

const CONTACT_MAX = 4000;

export const createContact = guard(async (ctx) => {
  assertSameOrigin(ctx.request);
  const body = await readJson(ctx.request, 24 * 1024);
  const text = (v, max) => String(v == null ? '' : v).replace(/\r\n/g, '\n').trim().slice(0, max);
  const name = text(body.name, 40);
  const email = text(body.email, 120);
  const message = text(body.message, CONTACT_MAX);
  if (String(body.website || '').trim()) return json({ ok: true, accepted: true }); // 허니팟: 봇은 조용히 성공 응답
  if (!message || message.length < 5) throw adminError(400, 'invalid_message', '문의 내용을 5자 이상 적어 주세요.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw adminError(400, 'invalid_email', '이메일 형식을 확인해 주세요.');

  const store = storeOf(ctx.env);
  const secret = secretOf(ctx.env);
  const { clientIp } = await import('./http.mjs');
  const { sha256Hex, randomId } = await import('./auth.mjs');
  const ip = clientIp(ctx.request);
  const bucket = `rl:contact:${await sha256Hex(`${secret}:${ip}`)}`;
  const used = Number((await store.getText(bucket)) || 0);
  if (used >= 5) throw new ApiError(429, 'too_many_requests', '문의가 너무 많습니다. 잠시 뒤 다시 시도해 주세요.');

  const id = randomId('c_');
  const item = {
    id,
    name,
    email,
    message,
    createdAt: new Date().toISOString(),
    ipHash: (await sha256Hex(`${secret}:ip:${ip}`)).slice(0, 16),
  };
  await store.put(`contact:${id}`, item);
  const ids = (await store.get('contacts:index')) || [];
  await store.put('contacts:index', [id, ...(Array.isArray(ids) ? ids : [])].slice(0, 500));
  await store.putText(bucket, String(used + 1), { expirationTtl: 60 * 60 });
  return json({ ok: true, accepted: true, id }, 201);
});
