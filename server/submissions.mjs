// 비공개 '내 응모함' — 한 사용자의 응모 내역만 KV에 저장·조회합니다.
// 모든 키에 userId를 붙여, 다른 사용자의 id를 알아도 읽을 수 없게 합니다.

import { ApiError } from './http.mjs';
import { base64ToBytes, randomId } from './auth.mjs';

export const STATUSES = ['응모완료', '발표대기', '당첨', '미당첨'];
export const MAX_IMAGES = 3;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_TEXT = 20000;
const MAX_NOTE = 2000;
const MAX_NAME = 200;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function text(value, max) {
  return String(value == null ? '' : value).replace(/\r\n/g, '\n').trim().slice(0, max);
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

function validYmd(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

function normalizedDate(value) {
  const v = String(value || '').trim();
  if (!v) return '';
  if (validYmd(v)) return v;
  const m = v.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})/);
  if (m && validYmd(m[1]) && Number(m[2]) < 24 && Number(m[3]) < 60) return `${m[1]}T${m[2]}:${m[3]}`;
  return '';
}

export function validateSubmission(input = {}, { partial = false } = {}) {
  const errors = [];
  const out = {};

  const pick = (key) => (partial && !(key in input) ? undefined : input[key]);

  const eventName = pick('eventName');
  if (eventName !== undefined) {
    out.eventName = text(eventName, MAX_NAME);
    if (!out.eventName) errors.push('이벤트명을 적어 주세요.');
  }

  const organizer = pick('organizer');
  if (organizer !== undefined) out.organizer = text(organizer, 100);

  const appliedAt = pick('appliedAt');
  if (appliedAt !== undefined) {
    out.appliedAt = normalizedDate(appliedAt);
    if (!out.appliedAt) errors.push('응모 일시는 YYYY-MM-DD 또는 YYYY-MM-DDTHH:mm 형식으로 적어 주세요.');
  }

  const status = pick('status');
  if (status !== undefined) {
    out.status = String(status || '').trim();
    if (!STATUSES.includes(out.status)) errors.push(`상태는 ${STATUSES.join(' / ')} 중 하나여야 합니다.`);
  }

  const announceDate = pick('announceDate');
  if (announceDate !== undefined) {
    out.announceDate = normalizedDate(announceDate);
    if (String(announceDate || '').trim() && !out.announceDate) errors.push('발표일은 YYYY-MM-DD 형식으로 적어 주세요.');
  }

  const url = pick('url');
  if (url !== undefined) {
    out.url = String(url || '').trim().slice(0, 2000);
    if (out.url && !isHttpUrl(out.url)) errors.push('원문 URL은 http(s) 주소여야 합니다.');
  }

  const answer = pick('answer');
  if (answer !== undefined) out.answer = text(answer, MAX_TEXT);

  const memo = pick('memo');
  if (memo !== undefined) out.memo = text(memo, MAX_NOTE);

  return { errors, value: out };
}

/* ---------- 이미지 ---------- */

function imageExtension(type) {
  return { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[type] || 'bin';
}

export function validateImages(images) {
  if (images === undefined) return { errors: [], value: undefined };
  if (!Array.isArray(images)) return { errors: ['이미지 목록이 올바르지 않습니다.'], value: [] };
  if (images.length > MAX_IMAGES) return { errors: [`이미지는 최대 ${MAX_IMAGES}장까지 올릴 수 있습니다.`], value: [] };
  const errors = [];
  const value = [];
  images.forEach((img, i) => {
    const type = String(img && img.type || '').toLowerCase();
    const data = String(img && img.data || '');
    const name = text(img && img.name || `증빙-${i + 1}.${imageExtension(type)}`, 120);
    if (!IMAGE_TYPES.has(type)) {
      errors.push(`이미지 ${i + 1}: PNG·JPG·WEBP·GIF만 올릴 수 있습니다.`);
      return;
    }
    if (!data) {
      errors.push(`이미지 ${i + 1}: 데이터를 읽지 못했습니다.`);
      return;
    }
    const clean = data.replace(/\s+/g, '');
    let bytes;
    try {
      bytes = base64ToBytes(clean);
    } catch (e) {
      errors.push(`이미지 ${i + 1}: 데이터를 읽지 못했습니다.`);
      return;
    }
    if (!bytes.length) {
      errors.push(`이미지 ${i + 1}: 빈 이미지입니다.`);
      return;
    }
    if (bytes.byteLength > MAX_IMAGE_BYTES) {
      errors.push(`이미지 ${i + 1}: 3MB를 넘습니다.`);
      return;
    }
    value.push({ name, type, size: bytes.byteLength, data: clean });
  });
  return { errors, value };
}

/* ---------- 키 ---------- */

const subKey = (userId, id) => `sub:${userId}:${id}`;
const imgKey = (userId, id, i) => `img:${userId}:${id}:${i}`;
const indexKey = (userId) => `subs:${userId}`;

async function readIndex(store, userId) {
  const v = await store.get(indexKey(userId));
  return Array.isArray(v) ? v : [];
}

async function writeIndex(store, userId, ids) {
  await store.put(indexKey(userId), ids.slice(0, 500));
}

function sortSubs(list) {
  return list.sort((a, b) => String(b.appliedAt || '').localeCompare(String(a.appliedAt || '')) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export async function listForUser(store, userId) {
  const ids = await readIndex(store, userId);
  const items = [];
  for (const id of ids) {
    const sub = await store.get(subKey(userId, id));
    if (sub) items.push(sub);
  }
  return sortSubs(items);
}

export async function createForUser(store, userId, input) {
  const { errors, value } = validateSubmission(input);
  const images = validateImages(input.images);
  const all = [...errors, ...images.errors];
  if (all.length) throw new ApiError(400, 'invalid_submission', all[0], { errors: all });
  if (!value.status) value.status = '응모완료';

  const id = randomId('s_');
  const now = new Date().toISOString();
  const meta = [];
  for (const [i, img] of (images.value || []).entries()) {
    await store.putText(imgKey(userId, id, i), img.data);
    meta.push({ i, name: img.name, type: img.type, size: img.size });
  }
  const sub = { id, ...value, images: meta, createdAt: now, updatedAt: now };
  await store.put(subKey(userId, id), sub);
  const ids = await readIndex(store, userId);
  await writeIndex(store, userId, [id, ...ids.filter((x) => x !== id)]);
  return sub;
}

export async function getForUser(store, userId, id) {
  const sub = await store.get(subKey(userId, String(id || '')));
  return sub || null;
}

export async function updateForUser(store, userId, id, input) {
  const current = await getForUser(store, userId, id);
  if (!current) return null;
  const { errors, value } = validateSubmission(input, { partial: true });
  if (errors.length) throw new ApiError(400, 'invalid_submission', errors[0], { errors });
  const next = { ...current, ...value, updatedAt: new Date().toISOString() };
  if (input.images !== undefined) {
    const images = validateImages(input.images);
    if (images.errors.length) throw new ApiError(400, 'invalid_submission', images.errors[0], { errors: images.errors });
    for (let i = 0; i < (current.images || []).length; i += 1) await store.del(imgKey(userId, id, i));
    const meta = [];
    for (const [i, img] of (images.value || []).entries()) {
      await store.putText(imgKey(userId, id, i), img.data);
      meta.push({ i, name: img.name, type: img.type, size: img.size });
    }
    next.images = meta;
  }
  await store.put(subKey(userId, id), next);
  return next;
}

export async function deleteForUser(store, userId, id) {
  const current = await getForUser(store, userId, id);
  if (!current) return false;
  for (let i = 0; i < (current.images || []).length; i += 1) await store.del(imgKey(userId, id, i));
  await store.del(subKey(userId, id));
  const ids = await readIndex(store, userId);
  await writeIndex(store, userId, ids.filter((x) => x !== id));
  return true;
}

export async function imageForUser(store, userId, id, index = 0) {
  const current = await getForUser(store, userId, id);
  if (!current) return null;
  const meta = (current.images || [])[Number(index)];
  if (!meta) return null;
  const data = await store.getText(imgKey(userId, id, Number(index)));
  if (!data) return null;
  return { meta, data };
}
