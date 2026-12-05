// /api/* 응답은 어디에서도 캐시하지 않고, 브라우저가 내용을 추측하지 않게 합니다.
// 해지 확인 화면처럼 HTML을 돌려주는 API는 그 화면의 referrer 정책(같은 출처)을 그대로 둡니다.
export async function onRequest(context) {
  const response = await context.next();
  const url = new URL(context.request.url);
  if (!url.pathname.startsWith('/api/')) return response;
  const headers = new Headers(response.headers);
  headers.set('cache-control', 'no-store');
  headers.set('x-content-type-options', 'nosniff');
  const isHtml = (headers.get('content-type') || '').toLowerCase().includes('text/html');
  if (!isHtml) headers.set('referrer-policy', 'no-referrer');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
