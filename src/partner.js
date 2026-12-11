// 뉴스픽 파트너스 '추천 이슈' 네이티브 카드 (클라이언트).
// - 이벤트 목록 사이에 10~15개당 1장씩 들어갑니다(PARTNER_FIRST=10, PARTNER_EVERY=12, 최대 3장).
// - 이벤트 카드와 헷갈리지 않도록 카드 모양·배지를 다르게 두고, 링크에는 항상
//   서버(/api/partner/news)가 병합한 본인 파트너 코드(pn=661)가 붙습니다.
// - 카드가 없거나 요청이 실패하면 아무것도 그리지 않습니다 — 필터·검색·내 응모함과 무관합니다.

import { escapeHtml } from './lib.mjs';

export const PARTNER_FIRST = 10; // 첫 카드는 10번째 이벤트 뒤
export const PARTNER_EVERY = 12; // 그 뒤로 12개마다
export const PARTNER_MAX = 3; // 한 화면 최대 3장

/** 서버에서 파트너 링크가 병합된 기사 목록을 가져옵니다. 실패하면 빈 배열. */
export async function loadPartnerNews(limit = 10) {
  try {
    const res = await fetch(`/api/partner/news?limit=${encodeURIComponent(limit)}`, { cache: 'no-store' });
    if (!res.ok) return [];
    const body = await res.json();
    const list = Array.isArray(body?.articles) ? body.articles : [];
    return list
      .filter((a) => a && typeof a.url === 'string' && /newspic\.(kr|co\.kr)/.test(a.url) && /[?&]pn=661\b/.test(a.url))
      .slice(0, limit);
  } catch (err) {
    return [];
  }
}

/** 카드를 끼워 넣을 위치(이벤트 인덱스 앞) 목록 */
export function partnerInsertPositions(total, available) {
  const max = Math.min(Number(available) || 0, PARTNER_MAX);
  const out = [];
  for (let p = PARTNER_FIRST; p < total && out.length < max; p += PARTNER_EVERY) out.push(p);
  return out;
}

/** 기사 1건 → 네이티브 카드 HTML */
export function partnerCardHtml(article) {
  const title = escapeHtml(String(article?.title || '').slice(0, 160));
  const url = String(article?.url || '');
  if (!title || !/^https:\/\/([a-z0-9-]+\.)*newspic\.(kr|co\.kr)\//i.test(url)) return '';
  const summary = escapeHtml(String(article?.summary || '').slice(0, 80));
  const image = /^https:\/\//.test(String(article?.image || '')) ? String(article.image) : '';
  const href = escapeHtml(url);
  return `<aside class="pn-card" aria-label="추천 이슈 (제휴)">
  <p class="pn-head"><span class="pn-badge">추천 이슈</span><span class="pn-partner">제휴 · 뉴스픽</span></p>
  <a class="pn-link" href="${href}" target="_blank" rel="sponsored noopener noreferrer">
    ${image ? `<img class="pn-thumb" src="${escapeHtml(image)}" alt="" loading="lazy" width="96" height="72" referrerpolicy="no-referrer" />` : ''}
    <span class="pn-body">
      <strong class="pn-title">${title}</strong>
      ${summary ? `<span class="pn-summary">${summary}</span>` : ''}
      <span class="pn-more">뉴스픽에서 보기 ↗</span>
    </span>
  </a>
</aside>`;
}
