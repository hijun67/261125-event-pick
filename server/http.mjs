// HTTP 공통 — JSON 응답, 오류, 쿠키, 요청 본문 검사.
// Cloudflare Pages Functions와 node 테스트가 같은 코드를 씁니다.

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

export function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}

export function noContent(headers = {}) {
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store', ...headers } });
}

export function fail(status, code, message, extra = {}) {
  return json({ ok: false, error: code, message, ...extra }, status);
}

/** 모든 API 핸들러를 감싸 ApiError 를 그대로 JSON으로, 예상 못 한 오류는 503으로 돌려줍니다. */
export function guard(handler) {
  return async (ctx) => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (err instanceof ApiError) return apiErrorResponse(err);
      console.error('handler failed', err && err.message);
      return fail(503, 'service_unavailable', '잠시 후 다시 시도해 주세요.');
    }
  };
}

export function apiErrorResponse(err) {
  if (err instanceof ApiError) return fail(err.status, err.code, err.message, err.extra);
  console.error('api error', err);
  return fail(500, 'server_error', '잠시 후 다시 시도해 주세요.');
}

/* ---------- 쿠키 ---------- */

export function readCookie(request, name) {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== name) continue;
    return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

export function sessionCookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

export function clearedSessionCookie(name) {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

/* ---------- 요청 검사 ---------- */

export function isSameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true; // 브라우저가 아닌 클라이언트(curl 등)는 Origin을 보내지 않는다.
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch (e) {
    return false;
  }
}

export async function readJson(request, limit = 12 * 1024 * 1024) {
  const type = (request.headers.get('content-type') || '').toLowerCase();
  if (!type.includes('application/json')) {
    throw new ApiError(415, 'unsupported_media_type', 'JSON 본문으로 보내 주세요.');
  }
  const text = await request.text();
  if (text.length > limit) {
    throw new ApiError(413, 'payload_too_large', '보내는 내용이 너무 큽니다. 이미지는 장당 3MB까지입니다.');
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new ApiError(400, 'invalid_json', '요청 본문을 읽지 못했습니다.');
  }
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}
