#!/usr/bin/env node
// 주최 기관·기업의 공개 페이지를 읽어 data/events.json을 안전하게 갱신합니다.
// - 중계·목록 사이트는 쓰지 않습니다. sources.json의 공식 페이지만 읽습니다.
// - 직접 확인해 넣은 항목(source !== '자동수집')은 건드리지 않습니다.
// - 상세 페이지를 읽는 소스는 발표일·참여대상·공식 응모처·단계별 방법까지 채웁니다.
// - 로그인·CAPTCHA 우회는 하지 않습니다. 실패한 소스는 그대로 두고 다음 소스로 넘어갑니다.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

const DATA = 'data/events.json';
const UA = { 'User-Agent': 'EventPickBot/1.0 (+official event collector; https://event-pick.pages.dev/about)', 'Accept-Language': 'ko-KR,ko;q=0.9' };
const TIMEOUT = 15000;

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const sha = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
export const clean = (h = '') =>
  h
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&middot;/g, '·')
    .replace(/&lsquo;|&rsquo;/g, "'")
    .replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&hellip;/g, '…')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, ' ')
    .trim();
const norm = (s = '') => s.replace(/[\s\[\]\(\)·\-_,.!?~'"“”‘’]/g, '').toLowerCase();

/* ---------- 주최 구분 ---------- */
const CORP_RE = /(㈜|\(주\)|주식회사|자이|현대자동차|기아|삼성|LG|KT|SK|카카오|네이버|교보|예스24|무신사|쿠팡|배달의민족|스타벅스|투썸|메가박스|CGV|롯데|신세계|이마트|하나은행|국민은행|신한은행|우리은행|카카오뱅크|토스|동아일보|매경|한국경제|조선일보|중앙일보|한겨레|대원씨아이|밀리의서재|티켓베이|봉이|다이슨|아모레|오뚜기|농심|크라운|해태|롯데웰푸드|동서식품|빙그레|매일유업|제주항공|대한항공|아시아나)/;
const PUBLIC_RE = /(공사|공단|진흥원|연구원|연구소|재단|센터|박물관|미술관|도서관|대공원|시설관리|심사평가원|정보원|보험공단|연금공단|건강보험|산림복지|저작권위원회|진흥회|협회|조합|은행|증권|보험|대학교|병원|의료원)/;
const GOV_RE = /(정부|부$|청$|처$|위원회$|국회|법원|검찰|특별시|광역시|특별자치|자치도|자치시|[가-힣]+시$|[가-힣]+군$|[가-힣]+구$|[가-힣]+도$)/;
export function classify(organizer = '', fallback = '공공기관') {
  const name = organizer.replace(/\s+/g, ' ').trim();
  if (!name) return fallback;
  if (CORP_RE.test(name)) return '기업';
  if (PUBLIC_RE.test(name)) return '공공기관';
  if (GOV_RE.test(name)) return '정부·지자체';
  return fallback;
}

/* ---------- 카드사 '혜택 공지' 걸러내기 ---------- */
// 카드사 이벤트 목록에는 경품 응모가 아니라 연회비 캐시백·청구할인·무이자 할부·포인트 적립 같은
// 상시 혜택 공지가 대부분 올라옵니다(2026-12-15 수집분 202건 중 카드사 141건, 그중 응모·추첨은 5건).
// '공식 경품 이벤트' 보드라는 성격에 맞게, 참여(응모·추첨·퀴즈·증정) 신호가 없는 카드사 항목은 넣지 않습니다.
export const PRIZE_ENTRY_RE = /(추첨|당첨|응모|퀴즈|럭키|드로우|경품|증정|선물|굿즈|포토카드|기프티콘|행운권|룰렛|방청권|응원|투표|설문|댓글|스탬프|출석|공모|참여)/;
// 카드사가 아닌 곳(제과·서점·공공기관)의 목록에도 할인·적립 공지가 섞이므로, 혜택 어휘가 있고 참여 신호가 없으면 뺍니다.
export const BENEFIT_NOTICE_RE = /(할인|캐시백|청구할인|무이자|할부|적립|포인트|연회비|발급|쿠폰|혜택|무료|OFF|지원금|배송비|구독|리스트|사용|세일|특전|프리패스)/;
export const CARD_BOARD_RE = /카드$/;
/** 응모·추첨 신호가 없는 카드사 혜택 공지, 또는 할인·적립만 알리는 일반 혜택 안내인지 */
export function isBenefitNotice(ev = {}) {
  const title = String(ev.title || '');
  if (PRIZE_ENTRY_RE.test(title)) return false; // 응모·추첨·증정 신호가 있으면 경품 이벤트로 남깁니다.
  if (CARD_BOARD_RE.test(String(ev.organizer || '').trim())) return true; // 카드사 목록은 기본이 혜택 공지입니다.
  return BENEFIT_NOTICE_RE.test(title);
}

/* ---------- 공통 도우미 ---------- */
export function circledSteps(text = '') {
  const out = [];
  for (const m of String(text).matchAll(/[①②③④⑤⑥⑦⑧⑨⑩]\s*([^①②③④⑤⑥⑦⑧⑨⑩]{2,70})/g)) {
    const t = m[1].replace(/[\s,·/]+$/, '').trim();
    if (t) out.push(t.slice(0, 70));
  }
  return out.slice(0, 6);
}
export function stepLines(text = '') {
  const out = [];
  for (const m of String(text).matchAll(/STEP\s*(\d+)\s*[.．:：)]?\s*([^:：]{2,80})/gi)) {
    const t = m[2].replace(/\s+/g, ' ').trim();
    if (t && !out.includes(t)) out.push(t.slice(0, 80));
  }
  return out.slice(0, 6);
}
export function winnerCount(prize = '') {
  const m = String(prize).match(/([\d,]{1,7})\s*명/);
  return m ? `${m[1]}명` : '';
}
/** '2026. 12. 7.(월) …' 또는 '12월 7일' → 'YYYY-MM-DD' (연도가 없으면 yearHint 사용) */
export function looseDate(str = '', yearHint = '') {
  const s = String(str);
  let m = s.match(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  m = s.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (m && yearHint) return `${yearHint}-${String(m[1]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  return '';
}

async function get(url, extraHeaders, attempt = 1) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT);
  const retry = async (reason) => {
    // 연결이 끊기거나 서버가 잠시 5xx·429를 돌려주는 일시 실패는 조금 쉬었다 다시 읽습니다
    // (2026-12-06 부산시 이벤트 소스가 'fetch failed'로 한 번 실패한 뒤 정상 응답한 사례).
    if (attempt >= 3) return null;
    console.warn(`- ${url}: ${reason} — ${attempt}차 재시도`);
    await new Promise((r) => setTimeout(r, 800 * attempt));
    return get(url, extraHeaders, attempt + 1);
  };
  try {
    const res = await fetch(url, { headers: { ...UA, ...(extraHeaders || {}) }, signal: ac.signal });
    if (!res.ok) {
      if (res.status >= 500 || res.status === 429) {
        const again = await retry(`HTTP ${res.status}`);
        if (again) return again;
      }
      return { ok: false, status: res.status, html: '' };
    }
    return { ok: true, status: res.status, html: await res.text() };
  } catch (err) {
    const again = await retry(String(err));
    if (again) return again;
    return { ok: false, status: 0, html: '', error: String(err) };
  } finally {
    clearTimeout(timer);
  }
}

const typeFromText = (t = '') => {
  const s = String(t);
  if (/퀴즈|퍼즐|초성|OX|룰렛|QUIZ/i.test(s)) return '퀴즈';
  if (/공모|작품|출품|제출|모집/i.test(s)) return '공모전';
  return '경품·이벤트';
};

/* ---------- 서울시 내 손안에 서울: 이벤트 ---------- */
export function parseSeoulEvent(html, source) {
  const out = [];
  for (const chunk of html.split('<div class="slide"').slice(1)) {
    const link = chunk.match(/href="(\/missions\/\d+)"[^>]*title="상세 정보 보기"/);
    const title = chunk.match(/<p class="tit">([\s\S]*?)<\/p>/);
    const period = chunk.match(/<span class="tit">이벤트기간<\/span><\/th>\s*<td><div class="cont">([\s\S]*?)<\/div>/);
    if (!link || !title) continue;
    const t = clean(title[1]);
    if (!t || /누리집|바로가기/.test(t)) continue;
    const p = clean(period ? period[1] : '').match(/(\d{4})\.(\d{1,2})\.(\d{1,2})\.?(?:\s*\d{1,2}:\d{2})?\s*~\s*(\d{4})\.(\d{1,2})\.(\d{1,2})/);
    if (!p) continue;
    out.push({
      title: t,
      organizer: '서울특별시',
      start: `${p[1]}-${String(p[2]).padStart(2, '0')}-${String(p[3]).padStart(2, '0')}`,
      end: `${p[4]}-${String(p[5]).padStart(2, '0')}-${String(p[6]).padStart(2, '0')}`,
      type: typeFromText(t),
      category: source.category,
      url: 'https://mediahub.seoul.go.kr' + link[1],
      sourceLabel: '내 손안에 서울 이벤트',
      tags: ['서울특별시'],
      detail: true,
    });
  }
  return out;
}

/* ---------- 서울시 내 손안에 서울: 공모전 ---------- */
export function parseMediahub(html, source) {
  const out = [];
  for (const chunk of html.split('<div class="slide"').slice(1)) {
    const link = chunk.match(/href="(\/gongmo\/\d+)"/);
    const title = clean((chunk.match(/<p class="tit[^"]*">([\s\S]*?)<\/p>/) || [])[1] || '');
    const date = (chunk.match(/<p class="date">([\s\S]*?)<\/p>/) || [])[1] || '';
    const m = clean(date).match(/(\d{4})\.(\d{1,2})\.(\d{1,2})\.\s*~\s*(\d{4})\.(\d{1,2})\.(\d{1,2})\./);
    if (!link || !title || !m) continue;
    out.push({
      title,
      organizer: '서울특별시',
      start: `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`,
      end: `${m[4]}-${String(m[5]).padStart(2, '0')}-${String(m[6]).padStart(2, '0')}`,
      type: '공모전',
      category: source.category,
      url: 'https://mediahub.seoul.go.kr' + link[1],
      sourceLabel: '내 손안에 서울 공모전',
      tags: ['서울특별시', '공모전'],
      detail: true,
    });
  }
  return out;
}

/* ---------- 모두의 광장(소통24) 설문·투표 ---------- */
export function parseModu(html, source) {
  const out = [];
  for (const chunk of html.split('<li class="thm_card').slice(1)) {
    const link = chunk.match(/href="(\/front\/qustnrNew\/qustnrNewFrontView\.do\?[^"]+)"/);
    const period = chunk.match(/<p class="ac_period"><strong>(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})<\/strong>/);
    const title = clean((chunk.match(/<p class="ac_title">([\s\S]*?)<\/p>/) || [])[1] || '');
    const instt = clean((chunk.match(/<p class="ac_instt">([\s\S]*?)<\/p>/) || [])[1] || '');
    if (!link || !period || !title) continue;
    const bracket = title.match(/^【(.+?)】\s*(.*)$/);
    const t = bracket ? bracket[2] : title;
    if (!/퀴즈|이벤트|경품|추첨|선물|상품|응모|QUIZ|투표/i.test(t)) continue;
    const organizer = bracket ? bracket[1] : instt.split(' ')[0];
    out.push({
      title: t,
      organizer,
      start: period[1],
      end: period[2],
      prize: '원문 확인 (경품 유무는 설문마다 다름)',
      howTo: '모두의 광장에서 로그인 후 설문·투표 참여',
      type: /퀴즈|QUIZ/.test(title) ? '퀴즈' : '경품·이벤트',
      category: classify(organizer, source.category),
      url: 'https://modu.go.kr' + link[1].replace(/&amp;/g, '&').replace(/miv_pageNo=\d*/, 'miv_pageNo='),
      sourceLabel: '모두의 광장 설문 목록',
      tags: [organizer].filter(Boolean),
    });
  }
  return out;
}

/* ---------- 한국관광공사 관광e배움터 ---------- */
export function parseTouredu(html, source) {
  const out = [];
  const re = /<a href="([^"]*\/home\/support\/promotions\/prgs\/(\d+)[^"]*)"[\s\S]{0,600}?<\/a>/g;
  for (const m of html.matchAll(re)) {
    const text = clean(m[0]);
    const title = text
      .replace(/^\[이벤트\]\s*/, '')
      .replace(/\s*\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\s*~\s*\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\s*$/, '')
      .trim();
    const period = text.match(/(\d{4}\.\d{2}\.\d{2})\s*~\s*(\d{4}\.\d{2}\.\d{2})/);
    if (!title || !period) continue;
    out.push({
      title,
      organizer: '한국관광공사',
      start: period[1].replace(/\./g, '-'),
      end: period[2].replace(/\./g, '-'),
      prize: '원문 확인',
      howTo: '관광e배움터 이벤트 안내 확인',
      type: typeFromText(title),
      category: source.category,
      url: 'https://touredu.visitkorea.or.kr/home/support/promotions/prgs/' + m[2],
      sourceLabel: '관광e배움터 이벤트',
      tags: ['관광e배움터', '한국관광공사'],
    });
  }
  return out;
}

/* ---------- 공통: 연·월·일 → YYYY-MM-DD ---------- */
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/* ---------- 현대카드 진행 중 이벤트 ---------- */
export function parseHyundaiCard(html, source) {
  const out = [];
  const start = html.indexOf('id="event_list1"');
  const seg = start >= 0 ? html.slice(start) : html;
  for (const m of seg.matchAll(/<li>\s*<a href="([^"]*CPBEV0101_06[^"]*)"[^>]*>([\s\S]*?)<\/a>\s*<\/li>/g)) {
    const title = clean((m[2].match(/class="txt_title">([\s\S]*?)<\/span>/) || [])[1] || '');
    const date = clean((m[2].match(/class="txt_date">([\s\S]*?)<\/span>/) || [])[1] || '');
    const p = date.match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\s*~\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
    if (!title || !p) continue;
    out.push({
      title,
      organizer: '현대카드',
      start: ymd(p[1], p[2], p[3]),
      end: ymd(p[4], p[5], p[6]),
      type: typeFromText(title),
      category: source.category,
      url: 'https://www.hyundaicard.com' + m[1].replace(/&amp;/g, '&').replace(/&searchWord=$/, ''),
      sourceLabel: '현대카드 진행 중 이벤트',
      tags: ['현대카드'],
    });
  }
  return out;
}

/* ---------- KB국민카드 진행 중 이벤트 ---------- */
export function parseKbCard(html, source) {
  const out = [];
  for (const m of html.matchAll(/<li>\s*<a href="javascript:goDetail\('(\d+)'[^>]*>([\s\S]*?)<\/a>/g)) {
    const title = clean((m[2].match(/class="subject">([\s\S]*?)<\/span>/) || [])[1] || '');
    const date = clean((m[2].match(/class="date">([\s\S]*?)<\/span>/) || [])[1] || '');
    const p = date.match(/(\d{4})\.(\d{1,2})\.(\d{1,2})\s*~\s*(\d{4})\.(\d{1,2})\.(\d{1,2})/);
    if (!title || !p) continue;
    out.push({
      title,
      organizer: 'KB국민카드',
      start: ymd(p[1], p[2], p[3]),
      end: ymd(p[4], p[5], p[6]),
      type: typeFromText(title),
      category: source.category,
      url: `https://card.kbcard.com/BON/DVIEW/HBBMCXCRVNEC0001?mainCC=a&eventNum=${m[1]}`,
      sourceLabel: 'KB국민카드 진행 이벤트',
      tags: ['KB국민카드'],
    });
  }
  return out;
}

/* ---------- 롯데카드 이벤트 검색 결과(진행중만) ---------- */
export function parseLotteCard(html, source) {
  const out = [];
  const start = html.indexOf('class="resultList event"');
  const seg = start >= 0 ? html.slice(start) : html;
  for (const m of seg.matchAll(/<li[^>]*class="event"[^>]*>\s*<a href="#" onclick="goToLink\('([^']*evnBultSeq=\d+)'[^>]*>([\s\S]*?)<\/a><\/li>/g)) {
    const title = clean((m[2].match(/<b>([\s\S]*?)<\/b>/) || [])[1] || '');
    const date = clean((m[2].match(/class="date">([\s\S]*?)<\/span>/) || [])[1] || '');
    const state = clean((m[2].match(/<em>([\s\S]*?)<\/em>/) || [])[1] || '');
    if (!title || !/진행중/.test(state)) continue;
    const p = date.match(/(\d{4})\.(\d{1,2})\.(\d{1,2})\s*~\s*(\d{4})\.(\d{1,2})\.(\d{1,2})/);
    if (!p) continue;
    out.push({
      title,
      organizer: '롯데카드',
      start: ymd(p[1], p[2], p[3]),
      end: ymd(p[4], p[5], p[6]),
      type: typeFromText(title),
      category: source.category,
      url: 'https://www.lottecard.co.kr' + m[1],
      sourceLabel: '롯데카드 진행 이벤트',
      tags: ['롯데카드'],
    });
  }
  return out;
}

/* ---------- 배스킨라빈스 이벤트 ---------- */
export function parseBrEvent(html, source) {
  const out = [];
  for (const m of html.matchAll(/<li class="card-list__item[^"]*">\s*<a href="(view\.php\?seq=\d+[^"]*)"[^>]*>([\s\S]*?)<\/a>\s*<\/li>/g)) {
    const h3 = (m[2].match(/event-list-list__title">([\s\S]*?)<\/h3>/) || [])[1] || '';
    const title = clean(h3.replace(/<span class="event-list-list__category">[\s\S]*?<\/span>/g, ''));
    const date = clean((m[2].match(/event-list-list__date">([\s\S]*?)<\/p>/) || [])[1] || '');
    const p = date.match(/(\d{4})-(\d{1,2})-(\d{1,2})\s*~\s*(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!title || !p) continue;
    out.push({
      title,
      organizer: '배스킨라빈스',
      start: ymd(p[1], p[2], p[3]),
      end: ymd(p[4], p[5], p[6]),
      type: typeFromText(title),
      category: source.category,
      url: 'https://www.baskinrobbins.co.kr/play/event/' + m[1].replace(/&amp;/g, '&'),
      sourceLabel: '배스킨라빈스 이벤트',
      tags: ['배스킨라빈스'],
    });
  }
  return out;
}

/* ---------- 알라딘 이벤트 (schema.org Event 마이크로데이터) ---------- */
export function parseAladinEvent(html, source) {
  const out = [];
  for (const part of html.split('itemprop="event"').slice(1)) {
    const s = (part.match(/itemprop="startDate" content="(\d{4}-\d{2}-\d{2})"/) || [])[1];
    const e = (part.match(/itemprop="endDate" content="(\d{4}-\d{2}-\d{2})"/) || [])[1];
    const id = (part.match(/wevent\.aspx\?EventId=(\d+)/) || [])[1];
    const name = clean((part.match(/itemprop='name'><h3>([\s\S]*?)<\/h3>/) || [])[1] || '');
    if (!s || !e || !id || !name) continue;
    out.push({
      title: name,
      organizer: '알라딘',
      start: s,
      end: e,
      type: typeFromText(name),
      category: source.category,
      url: `https://www.aladin.co.kr/events/wevent.aspx?EventId=${id}`,
      sourceLabel: '알라딘 이벤트',
      tags: ['알라딘'],
    });
  }
  return out;
}

/* ---------- 농심 진행 중 이벤트 (JSON) ---------- */
export function parseNongshimEvent(json, source) {
  const out = [];
  for (const it of (json && json.list) || []) {
    if (it.isIng && it.isIng !== 'Y') continue;
    const s = looseDate(it.eventFrom);
    const e = looseDate(it.eventTo);
    const title = clean(String(it.title || it.silPath1Desc || '').replace(/<br\s*\/?>/gi, ' '));
    if (!title || !s || !e) continue;
    out.push({
      title,
      organizer: '농심',
      start: s,
      end: e,
      type: typeFromText(title),
      category: source.category,
      url: it.eventPath11 || `https://www.nongshim.com/promotion/event/progress_view?seq=${it.seq}`,
      sourceLabel: '농심 진행 중 이벤트',
      tags: ['농심'],
    });
  }
  return out;
}

/* ---------- 부산광역시 이벤트 게시판(부산민원120·부산시보 공통 표) ---------- */
export function parseBusanEvent(html, source) {
  const out = [];
  const base = source.baseUrl || 'https://www.busan.go.kr';
  for (const row of html.split('<tr>').slice(1)) {
    if (!/EVTView/.test(row)) continue;
    const state = clean((row.match(/<td[^>]*>(진행중|접수중|결과발표|종료|마감)<\/td>/) || [])[1] || '');
    if (!/진행중|접수중/.test(state)) continue;
    const link = row.match(/<a href="([^"]*EVTView[^"]*)">([\s\S]*?)<\/a>/);
    if (!link) continue;
    const title = clean(link[2]);
    const period = row.match(/<td>(\d{4}-\d{2}-\d{2})[^<]*부터<br\/>\s*(\d{4}-\d{2}-\d{2})[^<]*까지<\/td>/);
    if (!title || !period) continue;
    const target = clean((row.match(/<td>\s*(모두|회원|어린이|청소년|성인)\s*<\/td>/) || [])[1] || '');
    out.push({
      title,
      organizer: source.organizer || '부산광역시',
      start: period[1],
      end: period[2],
      type: typeFromText(title),
      category: source.category,
      target,
      url: base + link[1].replace(/&amp;/g, '&'),
      sourceLabel: source.name || '부산광역시 이벤트',
      tags: ['부산광역시'],
    });
  }
  return out;
}

/* ---------- 경기도뉴스포털 공모전 (접수중만) ---------- */
export function parseGgContest(html, source) {
  const out = [];
  for (const m of html.matchAll(/<li class="(ing|end)">([\s\S]*?)<\/li>/g)) {
    if (m[1] !== 'ing') continue;
    const href = (m[2].match(/<a href="([^"]+)"/) || [])[1] || '';
    const title = clean((m[2].match(/<div class="tit">([\s\S]*?)<\/div>/) || [])[1] || '');
    const date = clean((m[2].match(/<div class="date">[\s\S]*?<span>([\s\S]*?)<\/span>/) || [])[1] || '');
    const p = date.match(/(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})/);
    if (!href || !title || !p) continue;
    out.push({
      title,
      organizer: '경기도',
      start: p[1],
      end: p[2],
      type: '공모전',
      category: source.category,
      url: href.replace(/&amp;/g, '&'),
      sourceLabel: '경기도뉴스포털 공모전',
      tags: ['경기도', '공모전'],
    });
  }
  return out;
}

/* ---------- 인천광역시 진행중인 이벤트 (표) ---------- */
export function parseIncheonEvent(html, source) {
  const out = [];
  for (const row of html.split('<tr>').slice(1)) {
    const link = row.match(/<td class="al"><a href="([^"]+)">([\s\S]*?)<\/a><\/td>\s*<td>(\d{4}-\d{2}-\d{2})\s*~\s*(\d{4}-\d{2}-\d{2})<\/td>[\s\S]*?<td>\s*([^<]*)<\/td>\s*<\/tr>/);
    if (!link) continue;
    const state = clean(link[5] || '');
    if (!/진행|접수/.test(state) || /종료|마감/.test(state)) continue;
    out.push({
      title: clean(link[2]),
      organizer: '인천광역시',
      start: link[3],
      end: link[4],
      type: typeFromText(clean(link[2])),
      category: source.category,
      url: 'https://www.incheon.go.kr' + link[1].replace(/&amp;/g, '&'),
      sourceLabel: '인천광역시 진행중인 이벤트',
      tags: ['인천광역시'],
    });
  }
  return out;
}

/* ---------- 대구광역시 토크대구 설문·투표 ---------- */
// 목록은 서버가 그린 정적 HTML입니다. 항목마다 <div class="prog_area"><span>진행중</span> 기간</div> 뒤에
// 공유 스크립트(fn_kakaotalk('VOTEMID_00004900','제목',…))가 붙어 있어 ID·제목을 함께 읽습니다.
export function parseTalkDaegu(html, source) {
  const out = [];
  for (const part of html.split('<div class="prog_area">').slice(1)) {
    const head = clean(part.slice(0, 400));
    const state = (part.slice(0, 400).match(/<span>([^<]*)<\/span>/) || [])[1] || '';
    const p = head.match(/(\d{4})\.(\d{2})\.(\d{2})\s*~\s*(\d{4})\.(\d{2})\.(\d{2})/);
    const share = part.slice(0, 9000).match(/fn_kakaotalk\('([A-Z]+_\d+)','([^']{2,200})'/);
    if (!p || !share) continue;
    if (/종료|마감/.test(state)) continue;
    const title = clean(share[2]);
    if (!title) continue;
    out.push({
      title,
      organizer: '대구광역시',
      start: ymd(p[1], p[2], p[3]),
      end: ymd(p[4], p[5], p[6]),
      prize: '원문 확인 (참여자 추첨 경품 여부는 설문 안내 확인)',
      howTo: `${source.name || '토크대구'}에서 로그인 후 설문·투표 참여`,
      type: typeFromText(title),
      category: source.category,
      url: `https://talk.daegu.go.kr/index.do?menu_id=${source.menuId || '00000503'}&menu_link=/front/vote/voteDetailView.do&vote_id=${share[1]}`,
      sourceLabel: source.name || '토크대구 설문',
      tags: ['대구광역시'],
    });
  }
  return out;
}

/* ---------- 상세 본문에서 기간·경품·발표일 읽기(공지·이벤트 게시판 공통) ---------- */
export function periodFromText(text = '') {
  const s = String(text).replace(/\s+/g, ' ');
  const one = '(\\d{4})\\s*[.\\-/]\\s*(\\d{1,2})\\s*[.\\-/]\\s*(\\d{1,2})\\s*\\.?(?:\\s*\\([^)]{0,8}\\))?';
  const re = new RegExp(`(?:이벤트|응모|접수|참여|행사|공모)\\s*기간\\s*[:：]?\\s*${one}\\s*[~～\\-–]\\s*(?:(\\d{4})\\s*[.\\-/]\\s*)?(\\d{1,2})\\s*[.\\-/]\\s*(\\d{1,2})`);
  let m = s.match(re);
  if (!m) {
    m = s.match(new RegExp(`${one}\\s*[~～\\-–]\\s*(?:(\\d{4})\\s*[.\\-/]\\s*)?(\\d{1,2})\\s*[.\\-/]\\s*(\\d{1,2})`));
  }
  if (!m) return null;
  return { start: ymd(m[1], m[2], m[3]), end: ymd(m[4] || m[1], m[5], m[6]) };
}

export function enrichNotice(raw = {}, html = '') {
  const full = clean(html);
  const p = periodFromText(full);
  const yearHint = (p && p.end.slice(0, 4)) || (raw.end || '').slice(0, 4);
  const prizeM = full.match(/경품\s*(?:내역|안내)?\s*[:：]\s*([^※○□]{2,80})/);
  const announceM = full.match(/당첨(?:자)?\s*발표\s*[:：]?\s*([^※]{2,40})/);
  // 단계는 '참여 방법' 문단 안에서만 읽습니다(본문의 보기 번호 ①②③를 단계로 오인하지 않도록).
  const howBlock = (full.match(/(?:참여|응모)\s*방법\s*[:：]?\s*([\s\S]{0,400})/) || [])[1] || '';
  const isStep = (t) => /[가-힣]{2,}/.test(t); // 보기 번호(숫자만)는 단계로 보지 않습니다.
  let steps = circledSteps(howBlock).filter(isStep);
  if (steps.length < 2) steps = stepLines(howBlock).filter(isStep);
  return {
    ...raw,
    start: p ? p.start : raw.start,
    end: p ? p.end : raw.end,
    prize: prizeM ? cutAt(clean(prizeM[1])).slice(0, 90) : raw.prize,
    announceDate: raw.announceDate || (announceM ? looseDate(announceM[1], yearHint) : ''),
    steps: steps.length ? steps : raw.steps || [],
    howTo: steps.length ? steps.map((s, i) => `${'①②③④⑤⑥'[i] || ''} ${s}`.trim()).join(' ') : raw.howTo,
  };
}

/* ---------- 식품안전정보원 공지사항: 퀴즈·경품 이벤트 글 ---------- */
export function parseTfoodNotice(html, source) {
  const out = [];
  for (const row of html.split('<tr class="list_new">').slice(1)) {
    const seq = (row.match(/name="boardSeq\d+"[^>]*value="(\d+)"/) || [])[1];
    const title = clean((row.match(/detail\('\d+'\);\s*return false;"\s*>([\s\S]*?)<\/a>/) || [])[1] || '');
    const posted = (row.match(/<td class="center">(\d{4}-\d{2}-\d{2})<\/td>/) || [])[1] || '';
    if (!seq || !title) continue;
    if (!/이벤트|퀴즈|응모|경품|추첨|설문|공모/.test(title)) continue;
    if (/(당첨자|당첨)\s*발표|선정\s*결과|결과\s*안내/.test(title)) continue;
    const monthDay = title.match(/\(\s*~\s*(\d{1,2})\/(\d{1,2})\s*\)/);
    const year = posted.slice(0, 4) || today.slice(0, 4);
    out.push({
      title: title.replace(/^(\[이벤트\]|\[공지\])\s*/, '').replace(/\(\s*~\s*\d{1,2}\/\d{1,2}\s*\)/, '').trim(),
      organizer: '식품안전정보원',
      start: posted,
      end: monthDay ? ymd(year, monthDay[1], monthDay[2]) : '',
      prize: '원문 확인',
      howTo: '식품안전정보원 공지 본문의 응모 폼으로 참여',
      type: typeFromText(title),
      category: source.category,
      url: `https://tfood.go.kr/tfweb/ncs/ncs104View.do?boardSeq=${seq}&menuCd=0001`,
      sourceLabel: '식품안전정보원 공지',
      tags: ['식품안전정보원', '퀴즈'],
    });
  }
  return out;
}

/* ---------- 국립기상과학관(기상청) 이벤트 게시판 ---------- */
export function parseKmaEvent(html, source) {
  const out = [];
  const base = source.baseUrl || 'https://science.kma.go.kr';
  for (const part of html.split('<li>').slice(1)) {
    const link = part.match(/href="([^"]*viewMode=view[^"]*idx=(\d+)[^"]*)"/);
    const title = clean((part.match(/<span class="sbj">([\s\S]*?)<\/span>/) || [])[1] || '');
    const p = clean((part.match(/<span class="date">([\s\S]*?)<\/span>/) || [])[1] || '').match(/(\d{4})\/(\d{2})\/(\d{2})\s*~\s*(\d{4})\/(\d{2})\/(\d{2})/);
    if (!link || !title || !p) continue;
    out.push({
      title,
      organizer: source.organizer || '국립기상과학관',
      start: ymd(p[1], p[2], p[3]),
      end: ymd(p[4], p[5], p[6]),
      prize: '원문 확인',
      howTo: '게시글의 참여 방법(팔로우·댓글·폼 제출) 확인',
      type: typeFromText(title),
      category: source.category,
      url: base + link[1].replace(/&amp;/g, '&'),
      sourceLabel: source.name || '국립기상과학관 이벤트',
      tags: [source.organizer || '기상청'],
    });
  }
  return out;
}

/* ---------- 한국우표포털(K-stamp) 이벤트 게시판 ---------- */
export function parseStampEvent(html, source) {
  const out = [];
  for (const part of html.split('<li>').slice(1)) {
    const btn = part.match(/value="post:(\d+):\d+"[\s\S]{0,200}?title="([^"]{2,200})"/);
    if (!btn) continue;
    const title = clean(btn[2]);
    if (!/이벤트|퀴즈|응모|경품|추첨|설문/.test(title)) continue;
    if (/당첨자\s*발표/.test(title)) continue;
    out.push({
      title: title.replace(/^\[이벤트\]\s*/, '').trim(),
      organizer: '한국우정사업진흥원',
      start: '',
      end: '',
      prize: '원문 확인',
      howTo: '우표포털 이벤트 본문의 응모 방법 확인',
      type: typeFromText(title),
      category: source.category,
      url: `https://stamp.epost.go.kr/portal/board/board.jsp?bbsno=${btn[1]}&id=spev0101`,
      sourceLabel: '한국우표포털 이벤트',
      tags: ['우정사업본부', '우표포털'],
    });
  }
  return out;
}

/* ---------- 국민권익위원회 설문조사 목록(JSON) ---------- */
export function parseAcrcSurvey(json, source) {
  const out = [];
  const list = (json && json.model && json.model.surveyList) || (json && json.surveyList) || [];
  for (const s of list) {
    if (!/진행/.test(String(s.status || ''))) continue;
    const p = String(s.qsnYmd || '').match(/(\d{4})-(\d{2})-(\d{2})\s*~\s*(\d{4})-(\d{2})-(\d{2})/);
    const title = clean(String(s.sbjt || ''));
    if (!p || !title || /테스트/.test(title)) continue;
    out.push({
      title,
      organizer: '국민권익위원회',
      start: ymd(p[1], p[2], p[3]),
      end: ymd(p[4], p[5], p[6]),
      prize: '원문 확인 (설문 응답자 대상 경품 추첨 여부는 설문 첫 화면 안내)',
      howTo: '국민권익위원회 설문 페이지에서 응답 제출(로그인 불필요)',
      type: typeFromText(title),
      category: source.category,
      url: `https://www.acrc.go.kr/survey/surveyVote.es?qsnId=${s.qsnId}`,
      sourceLabel: '국민권익위원회 설문조사',
      tags: ['국민권익위원회', '설문'],
    });
  }
  return out;
}

/* ---------- 행정안전부 착한가격업소 공지(이벤트 글) ---------- */
export function parseGoodPriceNotice(html, source) {
  const out = [];
  for (const row of html.split('<tr>').slice(1)) {
    const m = row.match(/boardInfo\.do\?bbsId=(BBSCTT_\d+)&(?:amp;)?bbscttSn=(\d+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!m) continue;
    const title = clean(m[3]);
    const posted = (row.match(/<td>(\d{4}-\d{2}-\d{2})<\/td>/) || [])[1] || '';
    if (!title || !/이벤트|퀴즈|응모|경품|추첨|설문/.test(title)) continue;
    out.push({
      title: title.replace(/^\[이벤트\]\s*/, '').trim(),
      organizer: '행정안전부',
      start: posted,
      end: '',
      prize: '원문 확인',
      howTo: '착한가격업소 누리집 공지의 설문 링크로 참여',
      type: typeFromText(title),
      category: source.category,
      url: `https://www.goodprice.go.kr/cmnt/boardInfo.do?bbsId=${m[1]}&bbscttSn=${m[2]}`,
      sourceLabel: '행정안전부 착한가격업소 공지',
      tags: ['행정안전부', '착한가격업소'],
    });
  }
  return out;
}

export const PARSERS = {
  acrcSurvey: parseAcrcSurvey,
  goodPriceNotice: parseGoodPriceNotice,
  seoulEvent: parseSeoulEvent,
  talkDaegu: parseTalkDaegu,
  tfoodNotice: parseTfoodNotice,
  kmaEvent: parseKmaEvent,
  stampEvent: parseStampEvent,
  mediahub: parseMediahub,
  modu: parseModu,
  touredu: parseTouredu,
  hyundaiCard: parseHyundaiCard,
  kbCard: parseKbCard,
  lotteCard: parseLotteCard,
  brEvent: parseBrEvent,
  aladinEvent: parseAladinEvent,
  nongshimEvent: parseNongshimEvent,
  busanEvent: parseBusanEvent,
  ggContest: parseGgContest,
  incheonEvent: parseIncheonEvent,
};

/* ---------- 상세 페이지에서 구조화 정보 읽기 ---------- */
/** 서울시 상세 페이지: <th><span class="tit">라벨</span></th><td><div class="cont">값</div></td> */
export function seoulFields(html) {
  const fields = {};
  for (const m of html.matchAll(/<th scope="row"><span class="tit">([\s\S]*?)<\/span><\/th>\s*<td><div class="cont">([\s\S]*?)<\/div>/g)) {
    const label = clean(m[1]);
    if (label) fields[label] = clean(m[2]);
  }
  return fields;
}

/** 상세 페이지의 schema.org Event(JSON-LD)를 읽습니다. 없으면 빈 객체. */
export function seoulJsonLd(html) {
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const j = JSON.parse(m[1].trim());
      const node = j['@type'] === 'Event' ? j : (j['@graph'] || []).find((n) => n && n['@type'] === 'Event');
      if (node) return node;
    } catch { /* 다른 블록은 무시 */ }
  }
  return {};
}

/** STEP 문장을 다음 STEP 전까지만 남겨 정리합니다. */
export function tidySteps(text = '') {
  const out = [];
  const parts = String(text).split(/STEP\s*\d+\s*[.．:：)]?/i).slice(1);
  for (const p of parts) {
    let t = clean(p);
    t = t.split(/이벤트\s*상세\s*안내|참여\s*기간\s*[:：]|당첨자\s*발표\s*[:：]|이벤트\s*경품\s*[:：]/)[0];
    t = t.replace(/^[.\-·\s]+/, '').trim();
    if (t.length > 4) out.push(t.slice(0, 80));
  }
  return out.slice(0, 6);
}

const cutAt = (s = '', marks = ['○', '□', '※', '📌', '●', '■', '▶', '문의', '이벤트 명', '이벤트 기간', '참여 기간', '참여 방법', '참여방법', '[이벤트', 'STEP']) => {
  let t = s;
  for (const mk of marks) {
    const i = t.indexOf(mk);
    if (i > 0) t = t.slice(0, i);
  }
  return t.replace(/[.。,\s]+$/, '').trim();
};

export function enrichSeoul(raw = {}, html = '') {
  const ld = seoulJsonLd(html);
  const fields = seoulFields(html);
  const props = {};
  for (const p of ld.additionalProperty || []) if (p && p.name) props[p.name] = clean(String(p.value || ''));
  const get = (k) => props[k] || fields[k] || '';

  const full = clean(html);
  const start = Math.max(full.indexOf('이벤트 명 :'), full.indexOf('공모명 :'));
  const bodyEnd = full.indexOf('좋아요', start + 40);
  const body = clean(`${ld.description || ''} ${start > 0 ? full.slice(start, bodyEnd > start ? bodyEnd : start + 2600) : ''}`);

  const organizerRaw = String((ld.organizer && ld.organizer.name) || get('주최') || raw.organizer || '').replace(/\s+/g, ' ').trim();
  const parent = String((ld.organizer && ld.organizer.parentOrganization && ld.organizer.parentOrganization.name) || '').trim();
  const isDept = organizerRaw.length <= 16 && /(과|팀|담당관|부|실|국)$/.test(organizerRaw) && !/(연구원|공사|공단|재단|센터|박물관|미술관|도서관|병원|위원회)/.test(organizerRaw) && !(parent && organizerRaw.includes(parent));
  const organizer = isDept && parent && !organizerRaw.includes(parent) ? `${parent} ${organizerRaw}` : organizerRaw;
  const start2 = (ld.startDate || '').slice(0, 10) || raw.start;
  const end2 = (ld.endDate || '').slice(0, 10) || raw.end;
  const yearHint = (end2 || raw.end || '').slice(0, 4);

  const announceRaw = get('결과발표') || get('발표일') || '';
  let announceDate = looseDate(announceRaw, yearHint);
  if (!announceDate) {
    const m = body.match(/당첨자\s*발표\s*[:：]?\s*([^※※]{2,40})/);
    if (m) announceDate = looseDate(m[1], yearHint);
  }
  const target = get('참여대상') || get('응모대상') || (ld.audience && ld.audience.audienceType) || '';
  const site = (get('누리집') || '').trim();

  let prize = '';
  const prizeMatch = body.match(/이벤트\s*경품\s*[:：]\s*([^※○□]{2,70})/i) || body.match(/경품\s*(?:내역|안내)?\s*[:：]\s*([^※○□]{2,70})/i);
  if (prizeMatch) prize = cutAt(clean(prizeMatch[1]));
  if (!prize) {
    const award = body.match(/(?:총\s*상금|상금|시상\s*규모|시\s?상\s?규모|시상\s*내역|상격)\s*[:：]?\s*([^※○□]{2,90})/);
    if (award) prize = cutAt(clean(award[1]));
  }

  let steps = tidySteps(ld.description || body);
  if (steps.length < 2) steps = stepLines(body);
  if (steps.length < 2) {
    const circled = circledSteps(`${raw.howTo || ''} ${body}`);
    if (circled.length >= 2) steps = circled;
  }
  if (!steps.length) {
    const m = body.match(/(?:참여\s*방법|응모\s*방법|접수\s*방법)\s*[:：]?\s*([\s\S]{6,140}?)(?:※|유의|당첨|문의|$)/);
    if (m) steps = [cutAt(clean(m[1])).slice(0, 90)];
  }

  const cautionMatch = body.match(/유의\s?사항\s*[:：]?\s*([\s\S]{6,240}?)(?:좋아요|목록|관련 누리집|이벤트 상세|$)/);
  const cautions = cautionMatch ? clean(cautionMatch[1]).slice(0, 220) : '';

  const descFirst = clean(String(ld.description || '')).split(/(?<=[.!?])\s/)[0] || '';
  const howTo = steps.length ? steps.map((s, i) => `${'①②③④⑤⑥'[i] || ''} ${s}`.trim()).join(' ') : (raw.howTo && raw.howTo !== '원문 확인' ? raw.howTo : (target ? `참여 대상: ${target}` : descFirst.slice(0, 110)));

  return {
    ...raw,
    title: clean(String(ld.name || raw.title)) || raw.title,
    organizer: organizer || raw.organizer,
    category: classify(organizer || raw.organizer, raw.category),
    start: start2,
    end: end2,
    prize: prize || '원문 확인',
    howTo: howTo || '원문 안내 확인',
    steps,
    cautions,
    announceDate,
    announceNote: announceRaw ? clean(announceRaw).slice(0, 80) : '',
    target: target.slice(0, 120),
    url: site && site !== raw.url ? site : raw.url,
    sourceLabel: raw.sourceLabel,
    tags: [...new Set([...(raw.tags || []), organizer].filter(Boolean))].slice(0, 4),
  };
}

function toEntry(raw) {
  return {
    id: 'auto-' + sha(raw.url + '|' + raw.title),
    title: raw.title,
    organizer: raw.organizer || '주최 미상',
    category: raw.category,
    type: raw.type,
    start: raw.start || '',
    end: raw.end,
    endTime: '',
    announceDate: raw.announceDate || '',
    announceNote: raw.announceNote || '',
    winners: raw.winners || winnerCount(raw.prize || '') || winnerCount(raw.title || ''),
    prize: raw.prize || '원문 확인',
    howTo: raw.howTo || '원문 확인',
    steps: raw.steps || [],
    cautions: raw.cautions || '',
    target: raw.target || '',
    url: raw.url,
    tags: (raw.tags || []).filter(Boolean).slice(0, 4),
    note: '',
    verifiedAt: today,
    addedAt: new Date().toISOString(),
    source: '자동수집',
    sourceLabel: raw.sourceLabel || '공식 페이지',
  };
}

async function main() {
  const db = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  const curated = db.filter((e) => e.source !== '자동수집');
  const prevAuto = new Map(db.filter((e) => e.source === '자동수집').map((e) => [e.id, e]));
  const config = JSON.parse(fs.readFileSync('sources.json', 'utf8'));

  let fetched = 0;
  const fresh = [];
  const okLabels = new Set();
  for (const source of config.sources) {
    const parser = PARSERS[source.kind];
    if (!parser) { console.warn(`- ${source.id}: 파서 없음(kind=${source.kind}), 건너뜀`); continue; }
    // 목록이 한 페이지에 다 나오지 않는 소스는 pages 만큼 더 읽습니다(모두의 광장은 9건씩 쪽을 넘김).
    const pageUrls = [source.url];
    const pageParam = source.pageParam || 'miv_pageNo';
    const pageCount = Math.max(1, Math.min(10, Number(source.pages) || 1));
    for (let p = 2; p <= pageCount; p += 1) {
      pageUrls.push(`${source.url}${source.url.includes('?') ? '&' : '?'}${pageParam}=${p}`);
    }
    let items = [];
    let ok = false;
    let status = 0;
    let error = '';
    let allOk = true;
    for (const [idx, pageUrl] of pageUrls.entries()) {
      const res = await get(pageUrl, source.headers);
      if (!res.ok) {
        if (idx === 0) { error = res.status || res.error; break; }
        // 뒷쪽 페이지가 실패하면 목록에 없다고 내리지 않도록 이 소스는 판정에서 뺀다.
        allOk = false;
        console.warn(`- ${source.id}: ${idx + 1}쪽 요청 실패(${res.status || res.error}) — 이번에는 목록 기준 삭제를 건너뜀`);
        continue;
      }
      ok = true;
      status = res.status;
      let payload = res.html;
      if (source.format === 'json') {
        try { payload = JSON.parse(res.html); } catch (err) {
          console.warn(`- ${source.id}: JSON 해석 실패 — 기존 데이터 유지`);
          ok = false;
          break;
        }
      }
      items.push(...parser(payload, source));
      if (idx < pageUrls.length - 1) await new Promise((r) => setTimeout(r, 250));
    }
    if (!ok) { console.warn(`- ${source.id}: 요청 실패(${status || error}) — 기존 데이터 유지`); continue; }
    const seenInSource = new Set();
    items = items.filter((it) => (seenInSource.has(it.url) ? false : (seenInSource.add(it.url), true)));
    const limited = source.limit ? items.slice(0, source.limit) : items;
    if (source.detail) {
      const detailed = [];
      for (const item of limited) {
        const res = await get(item.url);
        if (res.ok) {
          detailed.push(source.enrich === 'notice' ? enrichNotice(item, res.html) : enrichSeoul(item, res.html));
        } else {
          detailed.push(item);
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      items = detailed;
    } else {
      items = limited;
    }
    const beforeFilter = items.length;
    items = items.filter((it) => !isBenefitNotice(it));
    fetched += items.length;
    if (allOk) okLabels.add(source.id);
    console.log(`- ${source.id}: ${items.length}건 (HTTP ${status}${source.detail ? ', 상세 포함' : ''}${pageCount > 1 ? `, ${pageUrls.length}쪽` : ''})`);
    if (beforeFilter > items.length) console.log(`  · 카드사·할인 혜택 공지 ${beforeFilter - items.length}건 제외`);
    for (const raw of items) fresh.push({ ...toEntry(raw), sourceId: source.id });
  }

  const curatedTitles = new Set(curated.map((e) => norm(e.title)));
  const curatedKeys = new Set(curated.map((e) => `${norm(e.organizer)}|${e.end}`));
  const seen = new Set();
  const seenDup = new Set(); // 같은 주최·제목·마감일이 한 소스에 두 번 올라온 경우(중복 게시) 한 번만 남깁니다.
  const merged = [...curated];
  let added = 0;
  let updated = 0;

  const farLimit = new Date(Date.now() + 730 * 86400000).toISOString().slice(0, 10);
  // 중복 게시에서 남길 항목을 고정하기 위해 이미 저장된 항목을 먼저 봅니다(다음 실행에서 id가 바뀌는 것을 막음).
  const ordered = [...fresh].sort((a, b) => (prevAuto.has(b.id) ? 1 : 0) - (prevAuto.has(a.id) ? 1 : 0));
  for (const entry of ordered) {
    if (!entry.end || entry.end < today) continue;
    if (entry.end > farLimit) continue; // 출처의 오기(예: 2036년)나 상시 모집은 목록에서 뺍니다.
    if (curatedTitles.has(norm(entry.title))) continue;
    if (curatedKeys.has(`${norm(entry.organizer)}|${entry.end}`)) continue; // 직접 확인 항목과 주최·마감일이 겹치면 중복
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    const dupKey = `${norm(entry.organizer)}|${norm(entry.title)}|${entry.end}`;
    if (seenDup.has(dupKey)) continue;
    seenDup.add(dupKey);
    const old = prevAuto.get(entry.id);
    if (old) {
      merged.push({ ...old, ...entry, addedAt: old.addedAt || entry.addedAt });
      updated += 1;
    } else {
      merged.push(entry);
      added += 1;
    }
  }

  const before = db.length;
  // 수집에 성공한 소스의 자동 항목 중 이번 목록에 없는 것은 내려간 것으로 보고 뺍니다.
  const freshIds = new Set(fresh.map((e) => e.id));
  // 예전에 들어온 혜택 공지도 같은 기준으로 함께 걷어냅니다(직접 확인 항목은 건드리지 않음).
  const alive = merged.filter((e) => e.end >= today && (e.source !== '자동수집' || !isBenefitNotice(e)) && (e.source !== '자동수집' || !okLabels.has(e.sourceId) || freshIds.has(e.id)));
  alive.sort((a, b) => String(a.end).localeCompare(String(b.end)));

  fs.writeFileSync(DATA, JSON.stringify(alive, null, 2) + '\n');
  console.log(`수집 ${fetched}건 → 신규 ${added} · 갱신 ${updated} · 마감 지난 항목 정리 후 ${alive.length}건 (이전 ${before}건, 직접 확인 ${curated.length}건 유지)`);
}

/* ---------- --prune: 네트워크 없이 저장된 데이터에만 필터 적용 ---------- */
export function pruneStored(data, todayIso = today) {
  const kept = data.filter((e) => !isBenefitNotice(e) && e.end >= todayIso);
  return { kept, removed: data.length - kept.length };
}

function pruneMain() {
  const db = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  const before = db.filter((e) => e.source === '자동수집').length;
  const { kept, removed } = pruneStored(db);
  const after = kept.filter((e) => e.source === '자동수집').length;
  kept.sort((a, b) => String(a.end).localeCompare(String(b.end)));
  fs.writeFileSync(DATA, JSON.stringify(kept, null, 2) + '\n');
  console.log(`혜택 공지 정리: ${db.length}건 → ${kept.length}건 (자동수집 ${before} → ${after}, 제외 ${removed}건)`);
}

const invokedDirectly = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invokedDirectly && process.argv.includes('--prune')) {
  pruneMain();
} else if (invokedDirectly) {
  main().catch((err) => {
    console.error('수집 실패:', err);
    process.exitCode = 1;
  });
}
