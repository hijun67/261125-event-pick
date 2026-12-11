#!/usr/bin/env node
// data/events.json → public/ 정적 사이트 (목록·상세 페이지·sitemap·robots)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  dday, statusOf, ddayLabel, fmtPeriod, fmtDate, escapeHtml, entryTypeOf, prizeTypeOf, winnersOf, announceOf, stepsOf, summarize,
  channelOf, difficultyOf, costOf, isFreeEntry,
} from '../src/lib.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SITE = (process.env.SITE_URL || 'https://event.cones.info').replace(/\/$/, '');
const today = process.env.TODAY || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const now = new Date(`${today}T09:00:00+09:00`);

const all = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/events.json'), 'utf8'));
const events = all
  .filter((e) => e.end && e.end >= today)
  .sort((a, b) => String(a.end).localeCompare(String(b.end)));
const stats = summarize(events, now);

const PUB = path.join(ROOT, 'public');
fs.rmSync(path.join(PUB, 'e'), { recursive: true, force: true });
fs.mkdirSync(path.join(PUB, 'data'), { recursive: true });
fs.mkdirSync(path.join(PUB, 'e'), { recursive: true });

/* 정적 자원 복사 */
for (const f of ['style.css', 'auth-header.js', 'app.js', 'mybox.js', 'admin.js', 'newsletter.js', 'ads.js', 'partner.js', 'site.js', 'lib.mjs', 'favicon.svg', 'ads.txt']) {
  fs.copyFileSync(path.join(ROOT, 'src', f), path.join(PUB, f));
}

/* 목록 페이지 */
const jsonld = JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      name: '이벤트픽',
      url: `${SITE}/`,
      description: '정부·공공기관·기업이 직접 공고한 경품 이벤트·퀴즈·공모전을 주최 공식 페이지로 연결하는 보드',
      inLanguage: 'ko-KR',
    },
    {
      '@type': 'ItemList',
      name: '진행 중인 경품 이벤트·퀴즈·공모전',
      numberOfItems: events.length,
      itemListElement: events.slice(0, 30).map((e, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: e.title,
        url: `${SITE}/e/${e.id}`,
      })),
    },
  ],
});

/* 📬 뉴스레터 구독 — 목록·상세 페이지 하단(광고·푸터 위)에 같은 폼을 둡니다. */
const newsletterSection = (source) => `<section class="newsletter" id="newsletter" aria-labelledby="newsletter-title">
  <div class="newsletter-head">
    <span class="newsletter-mark" aria-hidden="true">📬</span>
    <div>
      <h2 id="newsletter-title">마감 임박 이벤트·새 경품 소식 받아보기</h2>
      <p>이번 주 마감되는 이벤트와 새로 올라온 공식 경품·공모전만 골라 보내 드립니다. 원할 때 메일의 해지 링크로 언제든 그만받을 수 있습니다.</p>
    </div>
  </div>
  <form class="newsletter-form" id="newsletter-form" data-source="${source}" novalidate>
    <div class="hp-field" aria-hidden="true"><label>웹사이트<input type="text" name="website" tabindex="-1" autocomplete="off" /></label></div>
    <label class="nl-email-field" for="newsletter-email">이메일 주소
      <input id="newsletter-email" name="email" type="email" inputmode="email" autocomplete="email" maxlength="254" placeholder="news@example.com" required />
    </label>
    <button type="submit" class="btn btn-primary nl-submit"><span aria-hidden="true">📬</span> 구독하기</button>
    <label class="nl-consent">
      <input type="checkbox" id="newsletter-agree" name="agree" required />
      <span>이벤트 소식 이메일 수신에 동의합니다. (<a href="/privacy">개인정보처리방침</a>)</span>
    </label>
    <p class="form-msg nl-msg" id="newsletter-msg" role="status" aria-live="polite"></p>
  </form>
</section>`;

const indexTpl = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
const index = indexTpl
  .replaceAll('{{NEWSLETTER}}', newsletterSection('index'))
  .replaceAll('{{SITE_URL}}', SITE)
  .replaceAll('{{COUNT}}', String(stats.total))
  .replaceAll('{{SOON}}', String(stats.soon))
  .replaceAll('{{CONTESTS}}', String(stats.contest))
  .replaceAll('{{CORP}}', String(stats.corp))
  .replaceAll('{{UPDATED}}', today)
  .replaceAll('{{JSONLD}}', jsonld.replace(/</g, '\\u003c'));
fs.writeFileSync(path.join(PUB, 'index.html'), index);

/* 비공개 '내 응모함' 페이지 (검색 노출 없음) */
const myboxTpl = fs.readFileSync(path.join(ROOT, 'src/mybox.html'), 'utf8');
fs.writeFileSync(path.join(PUB, 'mybox.html'), myboxTpl.replaceAll('{{SITE_URL}}', SITE));

/* 비공개 관리자 페이지 (검색 노출 없음 · 내용은 로그인 후 API에서만) */
const adminTpl = fs.readFileSync(path.join(ROOT, 'src/admin.html'), 'utf8');
fs.writeFileSync(path.join(PUB, 'admin.html'), adminTpl.replaceAll('{{SITE_URL}}', SITE));

/* 개인정보처리방침·이용약관 (애드센스 심사·회원제 운영 필수) */
for (const name of ['privacy', 'terms']) {
  const tpl = fs.readFileSync(path.join(ROOT, 'src', `${name}.html`), 'utf8');
  fs.writeFileSync(
    path.join(PUB, `${name}.html`),
    tpl.replaceAll('{{SITE_URL}}', SITE).replaceAll('{{UPDATED}}', today).replaceAll('{{COUNT}}', String(stats.total)),
  );
}

/* 데이터 (브라우저가 읽는 목록) */
fs.writeFileSync(path.join(PUB, 'data/events.json'), JSON.stringify({
  updatedAt: today,
  basisDate: today,
  count: events.length,
  summary: stats,
  events: events.map((e) => ({
    ...e,
    entryType: entryTypeOf(e),
    prizeType: prizeTypeOf(e),
    freeEntry: isFreeEntry(e),
    cost: costOf(e),
    winners: winnersOf(e),
    dday: dday(e.end, now),
    status: statusOf(e, now),
  })),
}, null, 1));

/* 상세 페이지 */
const head = (title, desc, canonical, ld) => `<!doctype html>
<html lang="ko" data-theme="light">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<meta name="description" content="${desc}" />
<link rel="canonical" href="${canonical}" />
<meta name="google-adsense-account" content="ca-pub-9904013117542370" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="이벤트픽" />
<meta property="og:locale" content="ko_KR" />
<meta property="og:url" content="${canonical}" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="${desc}" />
<meta name="twitter:card" content="summary" />
<meta name="theme-color" content="#f4f0e6" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="stylesheet" href="/style.css" />
<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-9904013117542370" crossorigin="anonymous"></script>
${ld ? `<script type="application/ld+json">${ld}</script>` : ''}
</head>`;

const footAdmin = `<a class="admin-link" href="/admin" aria-label="관리자" title="관리자" rel="nofollow">
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="5" y="10" width="14" height="10" rx="2.4" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></svg>
</a>`;

const adSlot = (name, cls = '') => `<aside class="ad-slot ${cls}" data-ad="${name}" aria-label="광고" hidden>
  <ins class="adsbygoogle" style="display:block" data-ad-client="ca-pub-9904013117542370" data-ad-format="auto" data-full-width-responsive="true"></ins>
</aside>`;

/* 모든 페이지가 같은 상단 헤더 계정 영역을 씁니다 — [로그인][회원가입] 은 맨 위 오른쪽, 로그인 뒤에는 [이름][내 응모함][로그아웃]. */
const authBlock = `<div class="top-auth" id="top-auth" data-auth="guest" role="group" aria-label="계정"><a class="auth-btn auth-login" href="/mybox?mode=login" data-auth-guest>로그인</a><a class="auth-btn auth-signup" href="/mybox?mode=register" data-auth-guest>회원가입</a><a class="auth-btn auth-account" href="/mybox" data-auth-member hidden title="내 응모함 열기"><span class="auth-avatar" aria-hidden="true">👤</span><span class="auth-name" data-auth-name>회원</span></a><a class="auth-btn auth-mybox" href="/mybox" data-auth-member hidden aria-label="내 응모함"><span aria-hidden="true">🔐</span><span class="auth-mybox-text">내 응모함</span></a><button type="button" class="auth-btn auth-logout" data-auth-logout data-auth-member hidden>로그아웃</button></div>`;

const topbar = `<header class="topbar"><div class="topbar-inner"><a class="brand" href="/"><span class="brand-mark" aria-hidden="true">🎯</span><span class="brand-name">이벤트픽</span><span class="brand-sub">공식 원문 직행</span></a><div class="top-actions"><a class="vt-btn" href="/" style="text-decoration:none">← 전체 목록</a>${authBlock}</div></div></header>`;

for (const e of events) {
  const ld = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: e.title,
    ...(e.start ? { startDate: e.start } : {}),
    endDate: e.end,
    eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    description: `${e.prize} — ${e.howTo}`,
    url: `${SITE}/e/${e.id}`,
    organizer: { '@type': 'Organization', name: e.organizer },
    inLanguage: 'ko-KR',
  }).replace(/</g, '\\u003c');

  const steps = stepsOf(e);
  const html = `${head(`${escapeHtml(e.title)} — ${escapeHtml(e.organizer)} ${escapeHtml(e.type)} | 이벤트픽`, escapeHtml(`${e.organizer} ${e.title} · 마감 ${fmtPeriod(e)} · ${e.prize}`), `${SITE}/e/${e.id}`, ld)}
<body>
${topbar}
<main class="detail-page">
  <a class="back" href="/">← 전체 목록</a>
  ${adSlot('top', 'ad-top')}
  <h1>${escapeHtml(e.title)}</h1>
  <p class="meta">${escapeHtml(e.organizer)} · ${escapeHtml(e.category)} · ${escapeHtml(e.type)} · <strong>${escapeHtml(ddayLabel(e, now))}</strong></p>
  <div class="facts">
    <div><span>응모 기간</span><b>${escapeHtml(fmtPeriod(e) || '원문 확인')}</b></div>
    <div><span>당첨 인원</span><b>${escapeHtml(winnersOf(e) || '원문 확인')}</b></div>
    <div><span>발표일</span><b>${escapeHtml(announceOf(e) || '원문 공고 확인')}</b></div>
    <div><span>응모 형태</span><b>${escapeHtml(entryTypeOf(e))}</b></div>
    <div><span>경품 유형</span><b>${escapeHtml(prizeTypeOf(e) === '기타' ? '원문 확인' : prizeTypeOf(e))}</b></div>
    <div><span>응모 채널</span><b>${escapeHtml(channelOf(e))}</b></div>
    <div><span>참여 난이도</span><b>${escapeHtml(difficultyOf(e))}</b></div>
    <div><span>참여 대상</span><b>${escapeHtml(e.target || '원문 확인')}</b></div>
  </div>
  <section class="prize-box"><h3>경품·시상</h3><p>${escapeHtml(e.prize || '원문 확인')}</p></section>
  <section class="step-box"><h3>단계별 응모 방법</h3>
    ${steps.length ? `<ol class="steps">${steps.map((s) => `<li>${escapeHtml(s)}</li>`).join('')}</ol>` : `<p class="muted-line">${escapeHtml(e.howTo || '원문 안내를 확인하세요.')}</p>`}
  </section>
  ${e.cautions ? `<section class="caution-box"><h3>유의사항</h3><p>${escapeHtml(e.cautions)}</p></section>` : ''}
  <div class="detail-actions">
    <a class="btn btn-primary btn-compact" href="${escapeHtml(e.url)}" target="_blank" rel="noopener noreferrer" aria-label="주최 공식 원문 새 창으로 열기">원문 <span aria-hidden="true">↗</span></a>
  </div>
  <p class="detail-note">경품·일정은 주최 측 사정으로 바뀔 수 있습니다. 응모 전 주최 공식 공고를 다시 확인하세요. 확인 ${escapeHtml(e.verifiedAt || today)} · ${escapeHtml(e.sourceLabel || '공식 페이지')}</p>
  ${newsletterSection('detail')}
  ${adSlot('detail', 'ad-detail')}
</main>
<footer class="site-foot"><div class="foot-inner"><p class="muted">수록 ${events.length}건 · 마지막 확인 ${today} · <a href="/about">소개·수집 원칙</a> · <a href="/privacy">개인정보처리방침</a> · <a href="/terms">이용약관</a></p>${footAdmin}</div></footer>
<script src="/auth-header.js" defer></script>
<script src="/newsletter.js" defer></script>
<script type="module" src="/ads.js"></script>
</body>
</html>`;
  fs.writeFileSync(path.join(PUB, 'e', `${e.id}.html`), html);
}

/* 소개 페이지 */
const about = `${head('소개·수집 원칙 | 이벤트픽', '이벤트픽이 무엇을, 어디서, 어떻게 모아 확인하는지와 응모 전 확인 사항을 정리했습니다.', `${SITE}/about`)}
<body>
${topbar}
<main class="detail-page">
  <a class="back" href="/">← 전체 목록</a>
  <h1>소개·수집 원칙</h1>
  <div class="detail-list" style="display:grid;gap:10px;margin-top:18px">
    <div><dt>무엇인가요</dt><dd>정부 부처·지방자치단체·공공기관·기업이 <strong>직접 공고한</strong> 경품 이벤트·퀴즈·공모전을 한 보드에 모아, 마감 D-day·당첨 인원·발표일·단계별 응모 방법과 함께 보여 주는 사이트입니다.</dd></div>
    <div><dt>어디서 모으나요</dt><dd>주최 기관·기업의 공식 누리집과 공고만 읽습니다. 서울시 <em>내 손안에 서울</em>(이벤트·공모전), 행정안전부 <em>모두의 광장</em>·<em>착한가격업소</em>, 부산광역시·부산시보 <em>이벤트</em>, 경기도뉴스포털 <em>공모전</em>, 인천광역시 <em>진행중인 이벤트</em>, 대구광역시 <em>토크대구</em>(설문·투표), 한국관광공사 <em>관광e배움터</em>, 기상청 <em>국립전북기상과학관</em>, 한국우표포털(K-stamp), 식품안전정보원, 국민권익위원회 <em>설문조사</em>, 현대카드·KB국민카드·롯데카드·배스킨라빈스·알라딘·농심의 공식 이벤트 목록은 자동 수집하고, 그 밖의 기업 이벤트는 공식 페이지를 직접 열어 경품·응모 방법·발표일을 확인합니다. 이벤트 중계·목록 사이트는 수집 대상에서 제외하며, 링크도 달지 않습니다.</dd></div>
    <div><dt>링크는 어디로 가나요</dt><dd>모든 항목의 <strong>공식 원문</strong> 버튼은 주최가 운영하는 응모·공고 페이지로 바로 연결됩니다. 중계 페이지를 거치지 않습니다.</dd></div>
    <div><dt>무엇을 넣지 않나요</dt><dd>마감이 지난 이벤트, 확인하지 못한 경품·일정, 로그인·결제가 있어야만 내용을 볼 수 있는 항목은 넣지 않습니다. 경품 유무가 불분명한 항목은 ‘원문 확인’으로 표시합니다.</dd></div>
    <div><dt>찜·참여 완료는 어디에 저장되나요</dt><dd>이 브라우저의 <code>localStorage</code>에만 저장됩니다. 서버로 보내지 않고, 다른 기기와 동기화되지 않습니다.</dd></div>
    <div><dt>응모는 어디서 하나요</dt><dd>모든 응모·제출은 주최 공식 페이지에서 직접 합니다. 이 사이트는 응모를 대신하지 않고, 결제하거나 개인정보를 넘기지 않습니다.</dd></div>
    <div><dt>확인할 점</dt><dd>경품·마감일·참가 자격은 주최 측 사정으로 바뀔 수 있습니다. 응모 전 원문 공고에서 자격·제출 형식·개인정보 제공 항목을 다시 확인하세요.</dd></div>
    <div><dt>추천 이슈 카드는 무엇인가요</dt><dd>목록 사이에 10~15개당 1장씩 들어가는 <strong>뉴스픽 파트너스 제휴 링크</strong>입니다. 카드에는 ‘추천 이슈’·‘제휴’ 배지를 붙이고, 두드리면 뉴스픽 기사 원문이 새 창으로 열립니다. 제휴 카드는 이벤트 목록·필터·정렬 순서에 영향을 주지 않으며, 응모 기록이나 개인정보를 함께 보내지 않습니다.</dd></div>
  </div>
  <p class="detail-note">기준일 ${today} · 수록 ${events.length}건 · 문의: 사이트 운영자</p>
</main>
<footer class="site-foot"><div class="foot-inner"><p class="muted"><a href="/">전체 목록으로</a> · <a href="/privacy">개인정보처리방침</a> · <a href="/terms">이용약관</a></p>${footAdmin}</div></footer>
<script src="/auth-header.js" defer></script>
</body></html>`;
fs.writeFileSync(path.join(PUB, 'about.html'), about);

/* 404 */
fs.writeFileSync(path.join(PUB, '404.html'), `<!doctype html>
<html lang="ko" data-theme="light"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>페이지를 찾을 수 없습니다 | 이벤트픽</title><link rel="stylesheet" href="/style.css" /></head>
<body>${topbar}
<main class="board"><p class="empty" style="padding-top:80px">요청한 페이지가 없습니다. 마감된 이벤트일 수 있습니다.<br /><a href="/">전체 목록으로 →</a></p></main><script src="/auth-header.js" defer></script></body></html>`);

/* sitemap · robots */
const urls = [`${SITE}/`, `${SITE}/about`, `${SITE}/privacy`, `${SITE}/terms`, ...events.map((e) => `${SITE}/e/${e.id}`)];
fs.writeFileSync(path.join(PUB, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u, i) => `  <url><loc>${u}</loc><lastmod>${today}</lastmod><changefreq>${i < 2 ? 'daily' : 'weekly'}</changefreq><priority>${i === 0 ? '1.0' : i === 1 ? '0.6' : '0.7'}</priority></url>`).join('\n')}
</urlset>
`);
fs.writeFileSync(path.join(PUB, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /mybox\nDisallow: /admin\n\nSitemap: ${SITE}/sitemap.xml\n`);

/* Cloudflare Pages 설정 (정적 사이트, 클린 URL) */
fs.writeFileSync(path.join(PUB, '_headers'), `/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  X-Frame-Options: SAMEORIGIN\n\n/data/*\n  Cache-Control: public, max-age=300\n\n/ads.txt\n  Content-Type: text/plain; charset=utf-8\n  Cache-Control: public, max-age=3600\n\n/robots.txt\n  Content-Type: text/plain; charset=utf-8\n\n/sitemap.xml\n  Content-Type: application/xml; charset=utf-8\n\n/mybox*\n  X-Robots-Tag: noindex, nofollow\n  Cache-Control: no-store\n\n/admin*\n  X-Robots-Tag: noindex, nofollow\n  Cache-Control: no-store\n`);

/* 정적 자산 캐시 무효화 — 배포할 때마다 CSS·JS 주소에 내용 해시(?v=)를 붙입니다.
   Cloudflare Pages 기본 캐시(max-age 4시간) 때문에 바뀐 스타일·스크립트가 늦게 반영되는 것을 막습니다. */
const ASSET_FILES = ['style.css', 'auth-header.js', 'app.js', 'mybox.js', 'admin.js', 'newsletter.js', 'ads.js', 'partner.js', 'site.js', 'lib.mjs'];
const assetHash = crypto.createHash('sha256');
for (const f of ASSET_FILES) assetHash.update(fs.readFileSync(path.join(PUB, f)));
const ASSET_V = assetHash.digest('hex').slice(0, 10);
const assetRe = new RegExp(`(["'])/(${ASSET_FILES.map((f) => f.replace('.', '\\.')).join('|')})\\1`, 'g');
const stampAssets = (html) => html.replace(assetRe, (m, q, f) => `${q}/${f}?v=${ASSET_V}${q}`);
// ES 모듈 안의 import 도 같은 해시를 답니다(ex: import ... from '/lib.mjs').
for (const f of ASSET_FILES.filter((x) => x.endsWith('.js'))) {
  const file = path.join(PUB, f);
  const js = fs.readFileSync(file, 'utf8');
  const next = js.replace(/(from\s+["'])\/([\w.-]+\.(?:js|mjs))(["'])/g, (m, a, dep, b) => `${a}/${dep}?v=${ASSET_V}${b}`);
  if (next !== js) fs.writeFileSync(file, next);
}
const stampTargets = [
  ...fs.readdirSync(PUB).filter((f) => f.endsWith('.html')).map((f) => path.join(PUB, f)),
  ...fs.readdirSync(path.join(PUB, 'e')).filter((f) => f.endsWith('.html')).map((f) => path.join(PUB, 'e', f)),
];
for (const file of stampTargets) {
  const html = fs.readFileSync(file, 'utf8');
  const next = stampAssets(html);
  if (next !== html) fs.writeFileSync(file, next);
}

console.log(`빌드 완료 — 이벤트 ${events.length}건(마감임박 ${stats.soon}건, 공모전 ${stats.contest}건) · 상세 페이지 ${events.length}개 · sitemap ${urls.length}개 URL (자산 v=${ASSET_V})`);
console.log(`기준일 ${today} · 사이트 ${SITE}`);
