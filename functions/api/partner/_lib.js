// 뉴스픽 파트너스(pn=661) 네이티브 카드 — 공용 파서·링크 병합 유틸.
// - m.newspic.kr 목록 HTML → 기사(제목·링크·이미지·요약)
// - 기사 링크의 pn(원문 언론사 코드)은 반드시 본인 파트너 코드로 덮어씁니다.
//   원문 URL 의 pn 이 남아 있으면 클릭 수익이 본인 계정에 잡히지 않습니다.

/** 사용자 본인 뉴스픽 파트너스 코드 */
export const NEWSPIC_PARTNER = {
  pn: '661',
  lcp: 'v9sIx86b',
  cp: 'H0cKa48w',
  utmSource: 'np260905v9sIx86b',
};

/* ------------------------------------------------------------------ */
/* 링크                                                                 */
/* ------------------------------------------------------------------ */

export function isNewspicUrl(raw) {
  try {
    const host = new URL(String(raw || '').trim()).hostname.toLowerCase();
    return /(^|\.)newspic\.kr$/.test(host) || /(^|\.)newspic\.co\.kr$/.test(host);
  } catch {
    return false;
  }
}

/**
 * 뉴스픽 기사 URL 에 본인 파트너 코드·추적 파라미터를 병합합니다. (뉴스픽이 아니면 그대로)
 * - pn: 원문에 어떤 값이 있어도 항상 본인 코드(661)로 덮어씀
 * - lcp · cp · utm_source: 항상 본인 값
 * - nid 등 나머지 파라미터는 유지
 */
export function mergePartnerUrl(articleUrl, tracking = NEWSPIC_PARTNER) {
  const raw = String(articleUrl || '').trim();
  if (!raw || !isNewspicUrl(raw)) return raw;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return raw;
  }
  const track = tracking || NEWSPIC_PARTNER;
  parsed.searchParams.set('pn', track.pn);
  if (track.lcp) parsed.searchParams.set('lcp', track.lcp);
  if (track.cp) parsed.searchParams.set('cp', track.cp);
  if (track.utmSource) parsed.searchParams.set('utm_source', track.utmSource);
  if (!parsed.searchParams.get('utm_medium')) parsed.searchParams.set('utm_medium', 'affiliate');
  if (!parsed.searchParams.get('utm_campaign')) {
    const nid = parsed.searchParams.get('nid');
    if (nid) parsed.searchParams.set('utm_campaign', nid);
  }
  return parsed.toString();
}

/* ------------------------------------------------------------------ */
/* HTML → 기사                                                          */
/* ------------------------------------------------------------------ */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  middot: '·',
  hellip: '…',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
};

function safeFromCodePoint(code) {
  try {
    return String.fromCodePoint(code);
  } catch {
    return '';
  }
}

export function decodeEntities(text = '') {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeFromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeFromCodePoint(parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

export function stripTags(html = '') {
  return decodeEntities(
    String(html)
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

const firstGroup = (text, re) => {
  const m = String(text).match(re);
  return m ? m[1] : '';
};

/** 기사 출처 줄(`연합뉴스 11.28`)을 제목으로 쓰지 않기 위한 판별 */
const looksLikeSourceLine = (text = '') => /^[가-힣A-Za-z0-9·&()\s]{1,24}\s+\d{1,2}[./]\d{1,2}\.?$/.test(String(text).trim());

/** m.newspic.kr 목록 HTML → 기사 배열 (제목·링크·이미지·요약) */
export function parseNewspicHtml(html = '', { base = 'https://m.newspic.kr', limit = 10 } = {}) {
  const text = String(html || '');
  const out = [];
  const seen = new Set();

  const absolute = (href = '') => {
    const value = decodeEntities(href).trim();
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    if (value.startsWith('//')) return `https:${value}`;
    return `${base}${value.startsWith('/') ? '' : '/'}${value}`;
  };

  const pickTitle = (block, { allowSourceLike = false } = {}) => {
    const candidates = [
      stripTags(firstGroup(block, /<h1[^>]*>([\s\S]*?)<\/h1>/i)),
      stripTags(firstGroup(block, /<p[^>]+class="[^"]*(?:heading|title|tit)[^"]*"[^>]*>([\s\S]*?)<\/p>/i)),
      stripTags(firstGroup(block, /<span[^>]+class="[^"]*(?:heading|title|tit)[^"]*"[^>]*>([\s\S]*?)<\/span>/i)),
      stripTags(firstGroup(block, /<h2[^>]*>([\s\S]*?)<\/h2>/i)),
      stripTags(firstGroup(block, /<img[^>]+alt="([^"]{10,})"/i)),
    ];
    for (const candidate of candidates) {
      const title = String(candidate || '').trim();
      if (title.length < 4) continue;
      if (!allowSourceLike && looksLikeSourceLine(title)) continue;
      return title;
    }
    return '';
  };

  const push = (hrefRaw, block) => {
    const link = absolute(hrefRaw);
    if (!link) return;
    const nid = (link.match(/[?&]nid=(\d+)/) || [])[1] || link;
    if (seen.has(nid)) return;
    const title = pickTitle(block);
    if (!title) return;
    seen.add(nid);
    const rawImage = firstGroup(block, /data-original="([^"]+)"/i) || firstGroup(block, /<img[^>]+src="([^"]+)"/i);
    const decodedImage = decodeEntities(rawImage).trim();
    const image = /^https?:\/\//i.test(decodedImage) ? decodedImage : '';
    const summaryCandidates = [
      stripTags(firstGroup(block, /<h2[^>]*>([\s\S]*?)<\/h2>/i)),
      stripTags(firstGroup(block, /<p[^>]+class="[^"]*des[^"]*"[^>]*>([\s\S]*?)<\/p>/i)),
    ].filter((value) => value && value !== title);
    out.push({ nid, title, link, image, summary: summaryCandidates[0] || '' });
  };

  const anchorRe = /<a\b[^>]*href="([^"]*\/view\.html\?nid=\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(text)) !== null) {
    if (out.length >= limit) break;
    const inner = m[2];
    let block = inner;
    if (!pickTitle(inner)) {
      const liStart = text.lastIndexOf('<li', m.index);
      const liEnd = text.indexOf('</li>', m.index);
      const articleStart = text.lastIndexOf('<article', m.index);
      const articleEnd = text.indexOf('</article>', m.index);
      const scopes = [];
      if (liStart !== -1 && liEnd > m.index) scopes.push(text.slice(liStart, liEnd + 5));
      if (articleStart !== -1 && articleEnd > m.index) scopes.push(text.slice(articleStart, articleEnd + 10));
      scopes.push(text.slice(m.index, Math.min(text.length, m.index + 1200)));
      for (const scope of scopes) {
        if (pickTitle(scope)) {
          block = scope;
          break;
        }
      }
    }
    push(m[1], block);
  }

  return out;
}

/**
 * 파싱한 기사에서 카드로 쓸 수 있는 것만 고르고 파트너 링크를 병합합니다.
 * 제목이 너무 짧거나 뉴스픽 링크가 아니면 버립니다.
 */
export function toPartnerArticles(list, { limit = 10, tracking = NEWSPIC_PARTNER } = {}) {
  const out = [];
  const seen = new Set();
  for (const raw of list || []) {
    const title = stripTags(raw?.title || '').slice(0, 160);
    const url = mergePartnerUrl(raw?.link || raw?.url || '', tracking);
    if (title.length < 8 || !url) continue;
    if (!isNewspicUrl(url)) continue;
    const key = (url.match(/[?&]nid=(\d+)/) || [])[1] || url;
    if (seen.has(key)) continue;
    seen.add(key);
    const image = /^https:\/\//i.test(String(raw?.image || '')) ? String(raw.image).slice(0, 400) : '';
    out.push({
      title,
      url,
      image,
      summary: stripTags(raw?.summary || '').slice(0, 80),
      source: '뉴스픽',
      nid: key,
    });
    if (out.length >= limit) break;
  }
  return out;
}
