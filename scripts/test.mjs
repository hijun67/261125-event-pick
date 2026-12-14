#!/usr/bin/env node
// 수집 파서 · 데이터 · 빌드 산출물 · 화면 로직을 검사합니다. 외부 네트워크는 쓰지 않습니다.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  dday, statusOf, ddayLabel, filterEvents, sortEvents, hotEvents, summarize, renderCard, renderRow, renderSpot, renderDetail,
  entryTypeOf, prizeTypeOf, winnersOf, announceOf, todayKST, escapeHtml, fmtDate, ENTRY_TYPES, PRIZE_TYPES,
  channelOf, difficultyOf, scaleOf, winnerCount, icsFor, CHANNELS, SCALES, DIFFICULTIES, costOf, isFreeEntry,
  newsletterDraft,
} from '../src/lib.mjs';
import {
  parseSeoulEvent, parseMediahub, parseModu, parseTouredu, seoulJsonLd, enrichSeoul, tidySteps, looseDate, classify,
  parseHyundaiCard, parseKbCard, parseLotteCard, parseBrEvent, parseAladinEvent, parseNongshimEvent,
  parseBusanEvent, parseGgContest, parseIncheonEvent, PARSERS,
  parseTalkDaegu, parseTfoodNotice, parseKmaEvent, parseStampEvent, parseAcrcSurvey, parseGoodPriceNotice, periodFromText, enrichNotice,
  isBenefitNotice, pruneStored, PRIZE_ENTRY_RE, BENEFIT_NOTICE_RE, CARD_BOARD_RE,
} from './collect.mjs';
import {
  register as apiRegister, login as apiLogin, logout as apiLogout, me as apiMe, changePassword as apiChangePassword, gate as apiGate,
  listSubmissions as apiList, createSubmission as apiCreate, readSubmission as apiRead,
  patchSubmission as apiPatch, removeSubmission as apiRemove, submissionImage as apiImage,
} from '../server/api.mjs';
import {
  adminOverview as apiAdminOverview, adminMembers as apiAdminMembers, adminSubmissions as apiAdminSubs,
  adminSubmission as apiAdminSub, adminImage as apiAdminImage, adminSettings as apiAdminSettings,
  adminRole as apiAdminRole, adminContacts as apiAdminContacts, siteSettings as apiSiteSettings,
  createContact as apiContact, ADSENSE_CLIENT,
} from '../server/admin.mjs';
import {
  startOAuth, oauthCallback, providerStatus, parseStateCookie, STATE_COOKIE,
} from '../server/oauth.mjs';
import { verifyPassword as verifyPasswordWith, SESSION_TTL, SESSION_TTL_MS } from '../server/auth.mjs';
import {
  subscribe as apiNlSubscribe, unsubscribe as apiNlUnsubscribe,
  adminNewsletterSubscribers as apiAdminNl, adminNewsletterDelete as apiAdminNlDelete,
  adminNewsletterSend as apiAdminNlSend, adminNewsletterStatus as apiAdminNlStatus,
  adminNewsletterLogs as apiAdminNlLogs, newsletterStatusOf, unsubscribeTokenFor,
} from '../server/newsletter.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TODAY = todayKST();
let pass = 0;
const fails = [];

function ok(name, cond, detail = '') {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fails.push(`${name}${detail ? ' — ' + detail : ''}`); console.log(`  ✗ ${name}${detail ? ' — ' + detail : ''}`); }
}

/* 1. 데이터 */
console.log('\n[1] 데이터 검증');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/events.json'), 'utf8'));
ok('항목 20건 이상', data.length >= 20, `${data.length}건`);
const ids = new Set(data.map((e) => e.id));
ok('id 중복 없음', ids.size === data.length);
const required = ['id', 'title', 'organizer', 'category', 'type', 'end', 'prize', 'howTo', 'url'];
const missing = data.flatMap((e) => required.filter((k) => !String(e[k] || '').trim()).map((k) => `${e.id}:${k}`));
ok('필수 필드 모두 채움', missing.length === 0, missing.slice(0, 5).join(', '));
ok('마감일이 모두 오늘 이후', data.every((e) => e.end >= TODAY), data.filter((e) => e.end < TODAY).map((e) => e.id).join(', '));
ok('마감일 형식 YYYY-MM-DD', data.every((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.end)));
ok('시작일은 없거나 YYYY-MM-DD', data.every((e) => !e.start || /^\d{4}-\d{2}-\d{2}$/.test(e.start)));
ok('분류 값이 정해진 3종', data.every((e) => ['정부·지자체', '공공기관', '기업'].includes(e.category)));
ok('유형 값이 정해진 3종', data.every((e) => ['경품·이벤트', '퀴즈', '공모전'].includes(e.type)));
ok('원문 URL http(s) 형식', data.every((e) => /^https?:\/\//.test(e.url)), data.filter((e) => !/^https?:\/\//.test(e.url)).map((e) => e.id).join(', '));
const cats = new Set(data.map((e) => e.category));
const types = new Set(data.map((e) => e.type));
ok('정부·지자체/공공기관/기업 모두 포함', cats.size === 3, [...cats].join(', '));
ok('경품·이벤트/퀴즈/공모전 모두 포함', types.size === 3, [...types].join(', '));
const soon = data.filter((e) => dday(e.end) <= 7).length;
ok('마감임박(D-7) 항목 존재', soon > 0, `${soon}건`);
// 자동 수집분은 목록에 당첨 인원이 없는 경우가 많아 '원문 확인'으로 둡니다.
// 직접 확인한 항목(source !== '자동수집')은 당첨 인원을 채워 두는 것이 원칙이므로 그 비율로 검사합니다.
const verified = data.filter((e) => e.source !== '자동수집');
ok('직접 확인 항목의 당첨 인원 60% 이상', verified.filter((e) => winnersOf(e)).length / Math.max(1, verified.length) >= 0.6, `${verified.filter((e) => winnersOf(e)).length}/${verified.length}`);
// 직접 확인 항목은 마감되면 데이터에서 정리되므로(12-06 마감 3건 정리로 20→17건) 고정 20건 불변식은 매일 깨집니다.
// 비율 검사(위 60% 이상)는 그대로 두고, 총량은 최소선으로 봅니다.
ok('당첨 인원이 채워진 항목 15건 이상', data.filter((e) => winnersOf(e)).length >= 15, `${data.filter((e) => winnersOf(e)).length}건`);
ok('발표일이 채워진 항목 존재', data.filter((e) => e.announceDate).length >= 5, `${data.filter((e) => e.announceDate).length}건`);
ok('발표일 형식', data.filter((e) => e.announceDate).every((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.announceDate)));
ok('단계별 응모 방법(2단계 이상) 항목 존재', data.filter((e) => (e.steps || []).length >= 2).length >= 3, `${data.filter((e) => (e.steps || []).length >= 2).length}건`);
ok('유의사항이 있는 항목 존재', data.filter((e) => e.cautions).length >= 3, `${data.filter((e) => e.cautions).length}건`);
ok('응모 형태 4종 이상 등장', new Set(data.map(entryTypeOf)).size >= 4, [...new Set(data.map(entryTypeOf))].join(', '));
ok('경품 유형 4종 모두 등장', PRIZE_TYPES.every((t) => data.some((e) => prizeTypeOf(e) === t)), JSON.stringify(PRIZE_TYPES.map((t) => [t, data.filter((e) => prizeTypeOf(e) === t).length])));
const freeCount = data.filter(isFreeEntry).length;
// 2026-12-15 카드사·할인 혜택 공지를 걷어내자(202 → 52건) 구매·결제형 항목이 크게 줄어
// 무료 응모 비중이 40%를 넘었습니다(12-15 22/52 = 42%). 상한을 60%로 두고 최소선은 그대로 봅니다.
ok('무료 추첨·응모 항목 10건 이상·전체의 60% 미만', freeCount >= 10 && freeCount < data.length * 0.6, `${freeCount}/${data.length}`);
const corpEvents = data.filter((e) => e.category === '기업');
// 기업 이벤트는 월 단위로 마감·신규가 반복되어(v2.1 때 19건 → 12월 초 12건) 고정 건수 불변식은 매일 깨집니다.
// 비중과 최소선으로 봅니다: 기업 이벤트가 12건 이상이고 전체의 35% 이상이면 보드 구성이 무너지지 않은 것으로 봅니다.
const corpShare = corpEvents.length / data.length;
ok('기업 이벤트 12건 이상 · 전체의 35% 이상', corpEvents.length >= 12 && corpShare >= 0.35, `${corpEvents.length}건 (${Math.round(corpShare * 100)}%)`);
const corpNew = corpEvents.filter((e) => ['LG유플러스', 'SK텔레콤', 'KT', '현대자동차', '이마트', 'CJ올리브영', '무신사', '스타벅스 코리아'].includes(e.organizer));
ok('기업 신규 주최 7곳 이상', new Set(corpNew.map((e) => e.organizer)).size >= 7, [...new Set(corpNew.map((e) => e.organizer))].join(', '));
ok('기업 이벤트는 마감일·경품·응모방법 모두 채움', corpEvents.every((e) => e.end && e.prize && e.howTo && e.url));
ok('기업 이벤트 URL이 주최 도메인', corpEvents.every((e) => {
  try { return !/(eventhouse|suto\.co|pickupcal|modupay|freeticket|contestkorea|moadeuk|getggulggeok|rewardrank)/i.test(new URL(e.url).hostname); } catch (err) { return false; }
}), corpEvents.map((e) => new URL(e.url).hostname).filter((h) => /(eventhouse|suto|pickupcal|modupay|freeticket|contestkorea|moadeuk|getggulggeok|rewardrank)/i.test(h)).join(','));
// 유튜브·블로그 채널은 직접 확인 항목 1~2건이 유일한 경우가 많아, 그 항목이 마감되면 일시적으로 0건이 됩니다(12-07 보들이TV 정리).
// 웹사이트·폼을 포함해 3종 이상이면 채널 구성이 무너지지 않은 것으로 봅니다.
const channelsPresent = CHANNELS.filter((c) => data.some((e) => channelOf(e) === c));
ok('응모 채널 3종 이상 · 웹사이트·폼 포함', channelsPresent.length >= 3 && channelsPresent.includes('웹사이트·폼'), JSON.stringify(CHANNELS.map((c) => [c, data.filter((e) => channelOf(e) === c).length])));
ok('참여 난이도 3종 모두 등장', DIFFICULTIES.every((d) => data.some((e) => difficultyOf(e) === d)), JSON.stringify(DIFFICULTIES.map((d) => [d, data.filter((e) => difficultyOf(e) === d).length])));
ok('당첨 규모 3구간 모두 등장', SCALES.every((s) => data.some((e) => scaleOf(e) === s)), JSON.stringify(SCALES.map((s) => [s, data.filter((e) => scaleOf(e) === s).length])));

/* 이벤트하우스(중계) 완전 제거 */
const rawData = fs.readFileSync(path.join(ROOT, 'data/events.json'), 'utf8');
ok('데이터에 eventhouse 문자열 0건', !/eventhouse/i.test(rawData));
ok('데이터에 중계 사이트 링크 없음', !/(eventhouse|링커리어|씽굿|위비티|공모전닷컴|대학내일|suto\.co|pickupcal|modupay|freeticket|contestkorea|moadeuk|getggulggeok|rewardrank)/i.test(rawData));
const sourcesText = fs.readFileSync(path.join(ROOT, 'sources.json'), 'utf8');
ok('sources.json에 eventhouse 없음', !/eventhouse/i.test(sourcesText));
const sourceList = JSON.parse(sourcesText).sources;
ok('sources.json 소스 10개 이상', sourceList.length >= 10, `${sourceList.length}개`);
ok('sources.json의 모든 kind에 파서 존재', sourceList.every((s) => typeof PARSERS[s.kind] === 'function'), sourceList.filter((s) => !PARSERS[s.kind]).map((s) => s.kind).join(', '));
ok('sources.json 소스 id 중복 없음', new Set(sourceList.map((s) => s.id)).size === sourceList.length);
ok('sources.json URL이 모두 http(s)', sourceList.every((s) => /^https?:\/\//.test(s.url)));
ok('자동 수집 소스에 정부·기업이 모두 포함', new Set(sourceList.map((s) => s.category)).size >= 3, [...new Set(sourceList.map((s) => s.category))].join(', '));
const collectText = fs.readFileSync(path.join(ROOT, 'scripts/collect.mjs'), 'utf8');
ok('수집 스크립트에 eventhouse 파서 없음', !/eventhouse/i.test(collectText));

/* 1-1. 카드사·할인 혜택 공지 필터 (2026-12-15) */
console.log('\n[1-1] 카드사·할인 혜택 공지 필터');
ok('카드사 항목은 응모·추첨·증정 신호가 있는 것만 남음', data.filter((e) => CARD_BOARD_RE.test(String(e.organizer || '').trim())).every((e) => PRIZE_ENTRY_RE.test(e.title)), data.filter((e) => CARD_BOARD_RE.test(String(e.organizer || '').trim()) && !PRIZE_ENTRY_RE.test(e.title)).map((e) => e.title).join(' / '));
ok('데이터에 혜택 공지형 항목 0건', data.every((e) => !isBenefitNotice(e)), data.filter((e) => isBenefitNotice(e)).map((e) => e.title).slice(0, 3).join(' / '));
ok('카드사 항목 3건 이상 유지(응모·추첨형)', data.filter((e) => CARD_BOARD_RE.test(String(e.organizer || '').trim())).length >= 3, `${data.filter((e) => CARD_BOARD_RE.test(String(e.organizer || '').trim())).length}건`);
ok('필터: 무이자 할부 안내 제외', isBenefitNotice({ title: '국세·지방세 부분 무이자 할부 혜택', organizer: 'KB국민카드' }));
ok('필터: 연회비 캐시백 제외', isBenefitNotice({ title: 'the Pink Edition3 신규 회원 연회비 캐시백 이벤트', organizer: '현대카드' }));
ok('필터: 즉시할인·적립 공지 제외', isBenefitNotice({ title: '유니온페이 중국/일본 10% 캐시백', organizer: 'KB국민카드' }) && isBenefitNotice({ title: '쓸수록 커지는 혜택 메리 체크마스', organizer: 'KB국민카드' }));
ok('필터: 카드사 추첨 이벤트는 유지', !isBenefitNotice({ title: '대한항공카드 이벤트 최대 1만 마일 적립 + 항공권&기프티콘 추첨', organizer: '현대카드' }));
ok('필터: 카드사 증정·굿즈는 유지', !isBenefitNotice({ title: '두산베어스 KB카드 선수 포토카드 증정!', organizer: 'KB국민카드' }) && !isBenefitNotice({ title: '받!자! 두산베어스 굿즈 두산베어스 KB체크카드', organizer: 'KB국민카드' }));
ok('필터: 카드사가 아닌 곳의 응모 이벤트는 유지', !isBenefitNotice({ title: '수능 끝! 버킷리스트 챌린지 — 응모하면 100% 선물', organizer: 'LG유플러스' }) && !isBenefitNotice({ title: '식품이력퀴즈 이벤트, 이력제품 찾아보자!', organizer: '식품안전정보원' }));
ok('필터: 카드사가 아닌 곳의 포인트·쿠폰 안내는 제외', isBenefitNotice({ title: '현대카드 M포인트 50% 사용', organizer: '배스킨라빈스' }) && isBenefitNotice({ title: 'T 우주패스 구독 혜택 (모바일교환권)', organizer: '배스킨라빈스' }));
ok('필터: 행운권 당첨 이벤트는 유지', !isBenefitNotice({ title: '배라 40주년x무신사 따자따자 무신사 행운권 100% 당첨 이벤트', organizer: '배스킨라빈스' }));
const pruned = pruneStored([
  { title: '신차 할부금융 다이렉트 최대 60개월로 빠르게!', organizer: 'KB국민카드', end: TODAY },
  { title: '두산베어스 KB카드 선수 포토카드 증정!', organizer: 'KB국민카드', end: TODAY },
  { title: '지난 이벤트', organizer: '부산광역시', end: '2026-01-01' },
  { title: '숨은그림 찾기 이벤트', organizer: '부산광역시', end: TODAY },
], TODAY);
ok('prune: 혜택 공지·마감 지난 항목만 제외', pruned.removed === 2 && pruned.kept.length === 2 && pruned.kept.some((e) => /포토카드/.test(e.title)) && pruned.kept.some((e) => /숨은그림/.test(e.title)), JSON.stringify(pruned.kept.map((e) => e.title)));

/* 2. 수집 파서 (실제 구조를 축약한 고정 HTML) */
console.log('\n[2] 수집 파서');
const seoulEvHtml = `<div class="slide"><div class="data"><a href="/missions/2000324" title="상세 정보 보기"><div class="event_info"><div class="tit_area"><span class="flag_md event">진행중</span><p class="tit">보들이TV 구독하고 댓글남기고 선물GET</p></div><div class="info_area"><table><tbody><tr><th scope="row"><span class="tit">이벤트기간</span></th><td><div class="cont">2026.11.24. 00:00 ~ 2026.12.06. 23:59</div></td></tr></tbody></table></div></div></a></div></div>`;
const sev = parseSeoulEvent(seoulEvHtml, { category: '정부·지자체' });
ok('서울 이벤트: 1건 파싱', sev.length === 1, String(sev.length));
ok('서울 이벤트: 제목·기간·상세 URL', sev[0] && sev[0].title === '보들이TV 구독하고 댓글남기고 선물GET' && sev[0].start === '2026-11-24' && sev[0].end === '2026-12-06' && sev[0].url.endsWith('/missions/2000324'), JSON.stringify(sev[0] || {}));

const mhHtml = `<div class="slide"><a href="/gongmo/2000791"><div class="info"><p class="tit ellipsis_66">2026 내가 소개하는 서울 숏폼 공모전</p><p class="date">2026.11.09. ~ 2026.11.27.</p><p class="type"><span>영상 콘텐츠</span></p></div></a></div>`;
const mh = parseMediahub(mhHtml, { category: '정부·지자체' });
ok('서울 공모전: 1건 파싱', mh.length === 1);
ok('서울 공모전: 제목·기간·상세 URL', mh[0] && mh[0].start === '2026-11-09' && mh[0].end === '2026-11-27' && mh[0].url.endsWith('/gongmo/2000791'), JSON.stringify(mh[0] || {}));

const moduHtml = `<li class="thm_card on"><a class="tabBlock" href="/front/qustnrNew/qustnrNewFrontView.do?menu_id=421&qustnr_id=abc"><div class="ac_cont"><p class="ac_period"><strong>2026-11-25 ~ 2026-12-11</strong></p><p class="ac_title">【해양수산부】&nbsp;수산물 인증제도 QUIZ 이벤트</p><p class="ac_instt">해양수산부 국립수산물품질관리원</p></div></a></li>`;
const md = parseModu(moduHtml, { category: '정부·지자체' });
ok('모두의 광장: 1건 파싱', md.length === 1);
ok('모두의 광장: 기관 분리·퀴즈 분류', md[0] && md[0].organizer === '해양수산부' && md[0].type === '퀴즈', JSON.stringify(md[0] || {}));
const noPrize = parseModu(`<li class="thm_card"><a href="/front/qustnrNew/qustnrNewFrontView.do?qustnr_id=x"><p class="ac_period"><strong>2026-11-24 ~ 2026-11-30</strong></p><p class="ac_title">【산림청】&nbsp;어떤 정보를 알고 싶으신가요?</p></a></li>`, { url: 'https://modu.go.kr/', category: '정부·지자체' });
ok('모두의 광장: 경품성 아닌 설문 제외', noPrize.length === 0);

const toureduHtml = `<a href="/home/support/promotions/prgs/14567?x=1"><span>[이벤트] 2026년 관광e배움터 하반기 수료왕</span><span>2026.11.18 ~ 2026.12.13</span></a>`;
const te = parseTouredu(toureduHtml, { url: 'https://touredu.visitkorea.or.kr/', category: '공공기관' });
ok('관광e배움터: 1건 파싱', te.length === 1);
ok('관광e배움터: 기간', te[0] && te[0].start === '2026-11-18' && te[0].end === '2026-12-13', JSON.stringify(te[0] || {}));

/* 2-1. 기업·지자체 공식 목록 파서 (실제 마크업 축약본) */
const hyundaiHtml = `<div class="box_list_event" id="event_list"><ul class="list_event" id="event_list1">
<li><a href="/cpb/ev/CPBEV0101_06.hc?bnftWebEvntCd=R91024&searchWord=">
<span class="imgbox"><img src="/a.png" alt="넥슨 카드"></span>
<span class="txt_title">넥슨 현대카드 Edition2 발급 시<br>연회비 상당 포인트 적립</span>
<span class="txt_date">2026. 12. 1 ~ 2026. 12. 31</span>
<span class="ico_end">종료</span></a></li></ul></div>`;
const hc = parseHyundaiCard(hyundaiHtml, { category: '기업' });
ok('현대카드: 1건 파싱', hc.length === 1, String(hc.length));
ok('현대카드: 제목·기간·상세 URL', hc[0] && hc[0].title === '넥슨 현대카드 Edition2 발급 시 연회비 상당 포인트 적립' && hc[0].start === '2026-12-01' && hc[0].end === '2026-12-31' && hc[0].url === 'https://www.hyundaicard.com/cpb/ev/CPBEV0101_06.hc?bnftWebEvntCd=R91024', JSON.stringify(hc[0] || {}));

const kbHtml = `<ul class="eventList"><li><a href="javascript:goDetail('1002867', '', '1');">
<span class="thumb"><img src="/b.png" alt=""></span>
<div class="evtlist-desc"><span class="subject">다이렉트 자동차보험<br>주유권+5개월 무이자할부</span>
<span class="date">2026.12.01~2026.12.31</span></div></a>`;
const kbc = parseKbCard(kbHtml, { category: '기업' });
ok('KB국민카드: 1건 파싱', kbc.length === 1, String(kbc.length));
ok('KB국민카드: 기간·상세 URL(eventNum)', kbc[0] && kbc[0].end === '2026-12-31' && kbc[0].url.endsWith('eventNum=1002867'), JSON.stringify(kbc[0] || {}));

const lotteHtml = `<ul class="resultList event">
<li class="event"><a href="#" onclick="goToLink('/app/LPBNFDA_V300.lc?evnBultSeq=11318','event','11318'); return false;">
<b>다이소엔로카 이용하고 다이소 50% 할인</b><span class="date"> 2026.9.21 ~ 2027.9.20 </span><em>진행중</em></a></li>
<li class="event"><a href="#" onclick="goToLink('/app/LPBNFDA_V300.lc?evnBultSeq=9999','event','9999'); return false;">
<b>지난 이벤트</b><span class="date"> 2025.1.1 ~ 2025.2.1 </span><em>종료</em></a></li></ul>`;
const lc = parseLotteCard(lotteHtml, { category: '기업' });
ok('롯데카드: 진행중 1건만 파싱', lc.length === 1, String(lc.length));
ok('롯데카드: 상세 URL(evnBultSeq)', lc[0] && lc[0].url === 'https://www.lottecard.co.kr/app/LPBNFDA_V300.lc?evnBultSeq=11318', JSON.stringify(lc[0] || {}));

const brHtml = `<li class="card-list__item event-list-list__item--promotion"><a href="view.php?seq=670&category=ALL" class=" card-list__link">
<div class="card-list__box"><p class="event-list-list__count">D-05</p></div>
<div class="card-list__content"><h3 class="event-list-list__title"><span class="event-list-list__category">프로모션</span>NICI 하트인형 사전예약</h3>
<p class="event-list-list__date">2026-12-03 ~ 2026-12-09</p></div></a></li>`;
const br = parseBrEvent(brHtml, { category: '기업' });
ok('배스킨라빈스: 1건 파싱', br.length === 1, String(br.length));
ok('배스킨라빈스: 분류 문구 제거·기간', br[0] && br[0].title === 'NICI 하트인형 사전예약' && br[0].end === '2026-12-09', JSON.stringify(br[0] || {}));

const aladinHtml = `<div itemprop="event" itemscope itemtype="http://schema.org/Event"><meta itemprop="startDate" content="2026-12-04" /><meta itemprop="endDate" content="2026-12-31" />
<a href='/events/wevent.aspx?EventId=319207' itemprop='url'>img</a>
<a href='/events/wevent.aspx?EventId=319207' class=ml><span itemprop='name'><h3>[단독] 디그 잇4 캔배지 세트</h3></span></a></div>`;
const al = parseAladinEvent(aladinHtml, { category: '기업' });
ok('알라딘: 1건 파싱', al.length === 1, String(al.length));
ok('알라딘: 마이크로데이터 기간·링크', al[0] && al[0].start === '2026-12-04' && al[0].end === '2026-12-31' && al[0].url === 'https://www.aladin.co.kr/events/wevent.aspx?EventId=319207', JSON.stringify(al[0] || {}));

const nsJson = { count: 2, list: [
  { seq: '1533', title: '매콤마요 볶음너구리<br>출시 기념 이벤트', eventFrom: '2026.11.19', eventTo: '2026.12.31', eventPath11: 'https://www.nongshim.com/promotion/event/view/2026/11_neoguri/mob/neoguri_event', isIng: 'Y' },
  { seq: '1500', title: '지난 이벤트', eventFrom: '2026.01.01', eventTo: '2026.02.01', eventPath11: '', isIng: 'N' },
] };
const ns = parseNongshimEvent(nsJson, { category: '기업' });
ok('농심: 진행중 1건만 파싱', ns.length === 1, String(ns.length));
ok('농심: 제목 줄바꿈 정리·기간', ns[0] && ns[0].title === '매콤마요 볶음너구리 출시 기념 이벤트' && ns[0].start === '2026-11-19' && ns[0].end === '2026-12-31', JSON.stringify(ns[0] || {}));

const busanHtml = `<table class="boardList"><tbody>
<tr><td>299</td><td class="align">진행중</td><td>모두</td><td class="txtLeft"><a href="/minwon/eventresult/EVTView?srchIdx=1836&prgcode=EVT_00000000001&event_gubun=SITE">부산시보 2026년 12월호 이벤트</a></td><td>2026-12-02 09:00 부터<br/>2026-12-24 18:00 까지</td><td>2026-12-28 13:00</td></tr>
<tr><td>298</td><td class="align">결과발표</td><td>모두</td><td class="txtLeft"><a href="/minwon/eventresult/EVTView?srchIdx=1835">당첨자 발표</a></td><td>2026-11-02 09:00 부터<br/>2026-11-22 18:00 까지</td><td>2026-11-24 18:00</td></tr>
</tbody></table>`;
const bu = parseBusanEvent(busanHtml, { category: '정부·지자체', organizer: '부산광역시', baseUrl: 'https://www.busan.go.kr', name: '부산광역시 이벤트' });
ok('부산: 진행중 1건만 파싱', bu.length === 1, String(bu.length));
ok('부산: 기간·절대 URL·참여대상', bu[0] && bu[0].end === '2026-12-24' && bu[0].url.startsWith('https://www.busan.go.kr/minwon/eventresult/EVTView') && bu[0].target === '모두', JSON.stringify(bu[0] || {}));

const ggHtml = `<ul class="list">
<li class="ing"><a href="http://www.gg.go.kr/gongmo/bbs/boardView.do?bsIdx=923&bIdx=1&menuId=4433" class="link"><div class="txt"><div class="tit">2026 경기도 정책 아이디어 공모전</div><div class="date"><span>2026-11-19~2026-12-16</span></div><div class="statue"> 접수중 </div></div></a></li>
<li class="end"><a href="http://www.gg.go.kr/gongmo/bbs/boardView.do?bIdx=2" class="link"><div class="txt"><div class="tit">마감 공모전</div><div class="date"><span>2026-09-01~2026-09-30</span></div><div class="statue"> 마감 </div></div></a></li></ul>`;
const gg = parseGgContest(ggHtml, { category: '정부·지자체' });
ok('경기 공모전: 접수중 1건만 파싱', gg.length === 1, String(gg.length));
ok('경기 공모전: 공모전 유형·기간', gg[0] && gg[0].type === '공모전' && gg[0].end === '2026-12-16', JSON.stringify(gg[0] || {}));

const incheonHtml = `<table><tbody>
<tr><td>27</td><td class="al"><a href="/IC020701/view?eventSn=370&amp;srchSttus=ING">2026 인천 시민 참여 이벤트</a></td><td>2026-12-01 ~ 2026-12-20</td><td>12</td><td> 진행중</td></tr>
<tr><td>26</td><td class="al"><a href="/IC020701/view?eventSn=369&amp;srchSttus=END">지난 이벤트</a></td><td>2026-10-26 ~ 2026-11-01</td><td>426</td><td> 종료</td></tr></tbody></table>`;
const ic = parseIncheonEvent(incheonHtml, { category: '정부·지자체' });
ok('인천: 종료 제외 1건 파싱', ic.length === 1, String(ic.length));
ok('인천: 기간·절대 URL', ic[0] && ic[0].end === '2026-12-20' && ic[0].url === 'https://www.incheon.go.kr/IC020701/view?eventSn=370&srchSttus=ING', JSON.stringify(ic[0] || {}));

/* 2-2. 2026-12-10 추가한 소스 파서 */
const daeguHtml = `<li><div class="prog_area"><span>진행중</span>2026.11.30~2026.12.13</div>
<div class="box_share"><a onclick="fn_kakaotalk('VOTEMID_00004900','2026년 토크대구 이용자 만족도 조사','',1044);">카카오톡</a></div></li>
<li><div class="prog_area"><span>종료</span>2026.11.20~2026.12.02</div>
<div class="box_share"><a onclick="fn_kakaotalk('VOTEMID_00004880','대구광역시 폭염 대응 시민 의견조사','',1402);">카카오톡</a></div></li>`;
const dg = parseTalkDaegu(daeguHtml, { category: '정부·지자체', menuId: '00000503', name: '대구광역시 토크대구 설문' });
ok('토크대구: 진행중 1건만 파싱', dg.length === 1, String(dg.length));
ok('토크대구: 제목·기간·상세 URL', dg[0] && dg[0].title === '2026년 토크대구 이용자 만족도 조사' && dg[0].start === '2026-11-30' && dg[0].end === '2026-12-13' && dg[0].url.includes('vote_id=VOTEMID_00004900'), JSON.stringify(dg[0] || {}));

const tfoodHtml = `<tr class="list_new"><td class="center">4<input type="hidden" name="boardSeq0" id="boardSeq0" value="29966" /></td>
<td><a href="#" onclick="javascript: detail('0'); return false;" >[이벤트] 식품이력퀴즈 이벤트, 이력제품 찾아보자!(~12/14)</a></td><td class="center">관리자</td><td class="center">2026-12-01</td></tr>
<tr class="list_new"><td class="center">3<input type="hidden" name="boardSeq1" id="boardSeq1" value="29900" /></td>
<td><a href="#" onclick="javascript: detail('1'); return false;" >[당첨자발표] 식품이력추적관리 퀴즈 이벤트</a></td><td class="center">관리자</td><td class="center">2026-09-18</td></tr>`;
const tf = parseTfoodNotice(tfoodHtml, { category: '공공기관' });
ok('식품안전정보원: 이벤트 글 1건만 파싱', tf.length === 1, String(tf.length));
ok('식품안전정보원: 제목 정리·마감일·상세 URL', tf[0] && tf[0].title === '식품이력퀴즈 이벤트, 이력제품 찾아보자!' && tf[0].end === '2026-12-14' && tf[0].url.includes('boardSeq=29966'), JSON.stringify(tf[0] || {}));

const kmaHtml = `<li><a href="/jbsci/kor/festival/event?viewMode=view&ca=&sel_search=&txt_search=&page=&idx=55" class="link"></a>
<dl><dd><span class="ico_ing">진행중</span><span class="sbj">2026년 24절기 SNS이벤트, 스물한 번째 절기 대설</span>
<span class="date"><strong>이벤트 기간</strong>2026/12/08~2026/12/21</span></dd></dl></li>`;
const km = parseKmaEvent(kmaHtml, { category: '공공기관', organizer: '국립전북기상과학관', baseUrl: 'https://science.kma.go.kr' });
ok('기상과학관: 1건 파싱', km.length === 1, String(km.length));
ok('기상과학관: 기간·절대 URL', km[0] && km[0].end === '2026-12-21' && km[0].url.startsWith('https://science.kma.go.kr/jbsci/'), JSON.stringify(km[0] || {}));

const stampHtml = `<li><button type="submit" form="portal-board-navigation" name="nav" value="post:2000403:1" class="portal-board-gallery-link" title="[당첨자 발표] 2027 정미년 연하우표 발행 이벤트"></button></li>
<li><button type="submit" form="portal-board-navigation" name="nav" value="post:2000389:1" class="portal-board-gallery-link" title="[이벤트] 2027 정미년(丁未年) 우표 속 동물은?"></button></li>`;
const st = parseStampEvent(stampHtml, { category: '공공기관' });
ok('우표포털: 당첨자 발표 제외 1건', st.length === 1, String(st.length));
ok('우표포털: 제목·상세 URL', st[0] && st[0].title === '2027 정미년(丁未年) 우표 속 동물은?' && st[0].url.includes('bbsno=2000389'), JSON.stringify(st[0] || {}));

const acrcJson = { model: { surveyList: [
  { qsnId: '202600006', status: '진행중', qsnYmd: '2026-12-08 ~ 2026-12-17', sbjt: '2026년 국민권익위원회 대표 홈페이지 이용자 만족도 조사' },
  { qsnId: '202600005', status: '완료', qsnYmd: '2026-08-10 ~ 2026-08-14', sbjt: '지난 설문' },
  { qsnId: '202600004', status: '진행중', qsnYmd: '2026-08-10 ~ 2026-08-14', sbjt: '(테스트) 테스트 설문' },
] } };
const ac = parseAcrcSurvey(acrcJson, { category: '정부·지자체' });
ok('권익위 설문: 진행중·테스트 제외 1건', ac.length === 1, String(ac.length));
ok('권익위 설문: 기간·상세 URL', ac[0] && ac[0].end === '2026-12-17' && ac[0].url.endsWith('qsnId=202600006'), JSON.stringify(ac[0] || {}));

const gpHtml = `<tr><td><img src="/images/public/sub/notice_display.png" alt=""></td><td style="text-align:left;">
<a href="/cmnt/boardInfo.do?bbsId=BBSCTT_00101&amp;bbscttSn=68" class="link" onclick="goInfo('68'); return false;">착한가격업소 및 홈페이지 이용자 만족도 설문조사 이벤트 안내 </a></td><td>관리자</td><td>2026-11-19</td><td>12,107</td></tr>
<tr><td></td><td style="text-align:left;"><a href="/cmnt/boardInfo.do?bbsId=BBSCTT_00101&amp;bbscttSn=67" class="link">2026년 예산 공개 안내</a></td><td>관리자</td><td>2026-11-10</td><td>120</td></tr>`;
const gp = parseGoodPriceNotice(gpHtml, { category: '정부·지자체' });
ok('착한가격업소: 이벤트 글 1건만 파싱', gp.length === 1, String(gp.length));
ok('착한가격업소: 제목·상세 URL', gp[0] && gp[0].url.includes('bbscttSn=68') && gp[0].organizer === '행정안전부', JSON.stringify(gp[0] || {}));

ok('periodFromText: 라벨 있는 기간', JSON.stringify(periodFromText('○ 이벤트 기간 : 2026. 11. 19.(목) ~ 12. 16.(수)')) === JSON.stringify({ start: '2026-11-19', end: '2026-12-16' }));
ok('periodFromText: 라벨 없는 기간', JSON.stringify(periodFromText('응모 2026.12.01(화)~2026.12.14(월) 마감')) === JSON.stringify({ start: '2026-12-01', end: '2026-12-14' }));
const noti = enrichNotice({ title: 't', url: 'u', prize: '원문 확인', howTo: '기본', organizer: '식품안전정보원', category: '공공기관' }, '<p>🎁 경품 : 아이스 아메리카노 100명<br>당첨자 발표 : 2026.12.18</p><p>2026.12.01 ~ 2026.12.14</p>');
ok('enrichNotice: 기간·경품·발표일', noti.end === '2026-12-14' && /아메리카노/.test(noti.prize) && noti.announceDate === '2026-12-18', JSON.stringify({ e: noti.end, p: noti.prize, a: noti.announceDate }));

/* 상세(JSON-LD) 보강 */
const ldHtml = `<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org', '@type': 'Event', name: '보들이TV 구독하고 댓글남기고 선물GET',
  startDate: '2026-11-24T00:00:00+09:00', endDate: '2026-12-06T23:59:00+09:00',
  organizer: { '@type': 'GovernmentOrganization', name: '서울시보건환경연구원 운영기획부', parentOrganization: { name: '서울특별시' } },
  audience: { '@type': 'Audience', audienceType: '누구나' },
  description: 'STEP 1. 영상 시청 & 구독 & 댓글 남기기 열심히 봅니다. STEP 2. 인증샷 캡처하기 구독 화면 1장. STEP 3. 인증샷 제출하기 링크에 업로드. 이벤트 상세 안내 당첨자 발표: 12월 7일 이벤트 경품: 편의점 상품권 5천원권 유의사항 참여는 1회만 가능합니다.',
  additionalProperty: [
    { '@type': 'PropertyValue', name: '주최', value: '서울시보건환경연구원 운영기획부' },
    { '@type': 'PropertyValue', name: '결과발표', value: '2026. 12. 7.(월) 홈페이지 공지 및 개별 문자 안내' },
    { '@type': 'PropertyValue', name: '누리집', value: 'https://mediahub.seoul.go.kr/missions/2000324' },
    { '@type': 'PropertyValue', name: '참여대상', value: '누구나' },
  ],
})}</script><p>본문</p>`;
const ld = seoulJsonLd(ldHtml);
ok('JSON-LD Event 인식', ld['@type'] === 'Event' && ld.name.includes('보들이'));
const enriched = enrichSeoul(sev[0], ldHtml);
ok('상세: 주최·분류', enriched.organizer.includes('보건환경연구원') && enriched.category === '공공기관', `${enriched.organizer}/${enriched.category}`);
ok('상세: 기간 덮어쓰기', enriched.start === '2026-11-24' && enriched.end === '2026-12-06');
ok('상세: 결과발표일 정규화', enriched.announceDate === '2026-12-07', enriched.announceDate);
ok('상세: 경품 추출', enriched.prize.includes('편의점 상품권'), enriched.prize);
ok('상세: STEP 3단계', enriched.steps.length === 3, JSON.stringify(enriched.steps));
ok('상세: 유의사항 추출', /참여는/.test(enriched.cautions || ''), enriched.cautions);
ok('상세: howTo가 단계 문장으로 구성', /①/.test(enriched.howTo) && /③/.test(enriched.howTo));
ok('상세: 누리집이 자기 페이지면 원문 유지', enriched.url.endsWith('/missions/2000324'));

ok('looseDate: 점 표기', looseDate('2026. 12. 7.(월) 공지') === '2026-12-07');
ok('looseDate: 월/일 + 연도 힌트', looseDate('12월 7일', '2026') === '2026-12-07');
ok('tidySteps: STEP 문장만', tidySteps('STEP 1. 시청하기 잘 봅니다 STEP 2. 댓글 달기 이벤트 상세 안내 참여 기간: 12월').join('|') === '시청하기 잘 봅니다|댓글 달기');
ok('classify: 공공기관', classify('서울미래인재재단') === '공공기관');
ok('classify: 기업', classify('카카오뱅크') === '기업');
ok('classify: 정부·지자체', classify('행정안전부') === '정부·지자체');

/* 3. 검색·필터·분류·렌더링 */
console.log('\n[3] 검색·필터·분류·렌더링');
const fixed = new Date('2026-11-26T09:00:00+09:00');
ok('D-day 계산 (11-26 → 12-02 = D-6)', dday('2026-12-02', fixed) === 6);
ok('D-DAY 표시', ddayLabel({ end: '2026-11-26' }, fixed) === 'D-DAY');
ok('내일 마감 표시', ddayLabel({ end: '2026-11-27' }, fixed) === '내일 마감');
ok('지난 이벤트는 종료', statusOf({ end: '2026-11-20' }, fixed) === '종료');
ok('마감임박 판정', statusOf({ end: '2026-12-01' }, fixed) === '마감임박' && statusOf({ end: '2026-12-20' }, fixed) === '진행중');

const sample = [
  { id: 'a', title: '모두의 광장 개편 퀴즈 이벤트', organizer: '행정안전부', category: '정부·지자체', type: '퀴즈', end: '2026-12-02', prize: '온누리상품권 5만원 4명', howTo: '① 퀴즈 풀기 ② 제출', steps: ['퀴즈 풀기', '제출'], winners: '4명', announceDate: '2026-12-10', tags: ['상품권'], addedAt: '2026-11-25T08:40:00+09:00', url: 'https://example.go.kr/a' },
  { id: 'b', title: '서울 숏폼 공모전', organizer: '서울특별시', category: '정부·지자체', type: '공모전', end: '2026-11-27', prize: '대상 300만원', howTo: '영상 제출', tags: ['영상'], addedAt: '2026-11-24T08:40:00+09:00', url: 'https://example.go.kr/b' },
  { id: 'c', title: '현대차 룰렛', organizer: '현대자동차', category: '기업', type: '경품·이벤트', end: '2026-12-21', prize: '에어팟 5 (3명)', howTo: '룰렛 돌리기', tags: ['에어팟'], addedAt: '2026-11-26T09:10:00+09:00', url: 'https://example.com/c' },
  { id: 'd', title: '건보 공모전', organizer: '국민건강보험공단', category: '공공기관', type: '공모전', end: '2026-12-04', prize: '총 상금 840만원 — 대상 300만원', howTo: '작품 제출', tags: ['공모'], addedAt: '2026-11-20T08:40:00+09:00', url: 'https://example.or.kr/d' },
];
ok('키워드 검색: 경품 텍스트', filterEvents(sample, { q: '상품권' }, fixed).map((e) => e.id).join('') === 'a');
ok('키워드 검색: 태그', filterEvents(sample, { q: '에어팟' }, fixed).map((e) => e.id).join('') === 'c');
ok('주최 필터', filterEvents(sample, { category: '기업' }, fixed).map((e) => e.id).join('') === 'c');
ok('유형 필터', filterEvents(sample, { entry: '공모·제출' }, fixed).map((e) => e.id).join('') === 'bd');
ok('응모 형태 필터: 댓글 외', filterEvents(sample, { entry: '퀴즈·퍼즐' }, fixed).map((e) => e.id).join('') === 'ac');
ok('경품 유형 필터: 상품권·페이', filterEvents(sample, { prize: '상품권·페이' }, fixed).map((e) => e.id).join('') === 'a');
ok('경품 유형 필터: 현물·전자기기', filterEvents(sample, { prize: '현물·전자기기' }, fixed).map((e) => e.id).join('') === 'c');
ok('경품 유형 필터: 상금·시상', filterEvents(sample, { prize: '상금·시상' }, fixed).map((e) => e.id).join('') === 'bd');
ok('마감임박 필터(D-7)', filterEvents(sample, { status: '마감임박' }, fixed).map((e) => e.id).join('') === 'ab');
ok('진행중 필터는 마감임박 제외', filterEvents(sample, { status: '진행중' }, fixed).map((e) => e.id).join('') === 'cd');
ok('내 찜 필터', filterEvents(sample, { status: '내 찜·참여완료', saved: new Set(['b']) }, fixed).map((e) => e.id).join('') === 'b');
ok('내 참여완료 필터', filterEvents(sample, { status: '내 찜·참여완료', done: new Set(['c']) }, fixed).map((e) => e.id).join('') === 'c');
ok('응모 채널 필터: 앱·기타', filterEvents(sample, { channel: '앱·기타' }, fixed).map((e) => e.id).join('') === 'c');
ok('응모 채널 필터: 웹사이트·폼', filterEvents(sample, { channel: '웹사이트·폼' }, fixed).map((e) => e.id).join('') === 'abd');
ok('응모 채널 지정값 우선', channelOf({ ...sample[0], channel: '유튜브' }) === '유튜브' && channelOf({ ...sample[1], howTo: '유튜브 구독 후 댓글' }) === '유튜브');
ok('참여 난이도 필터: 퀴즈·설문', filterEvents(sample, { difficulty: '퀴즈·설문' }, fixed).map((e) => e.id).join('') === 'a');
ok('참여 난이도 판정', difficultyOf(sample[1]) === '인증·공모' && difficultyOf(sample[2]) === '1분 간편' && difficultyOf(sample[0]) === '퀴즈·설문');
ok('당첨 규모 필터: ~30명', filterEvents(sample, { scale: '~30명' }, fixed).map((e) => e.id).join('') === 'ac');
ok('당첨 규모 계산', winnerCount({ prize: '총 150명 — 방청권 1인 1장 (추첨 140명)' }) === 150 && scaleOf({ prize: '3명' }) === '~30명' && scaleOf({ prize: '총 500명' }) === '100명+' && scaleOf({ prize: '상금 300만원' }) === '');
ok('필터 조합: 기업+1분 간편', filterEvents(sample, { category: '기업', difficulty: '1분 간편' }, fixed).map((e) => e.id).join('') === 'c');
/* 🎁 무료 추첨·응모만 — 구매·결제 없는 응모형만 남기는지 */
ok('무료 응모 판정: 퀴즈·설문은 무료', costOf(sample[0]) === 'free' && costOf({ title: '만족도 조사', type: '경품·이벤트', howTo: '설문 응답' }) === 'free');
ok('무료 응모 판정: 할인·캐시백은 제외', costOf({ title: '연회비 100% 캐시백 이벤트', type: '경품·이벤트' }) === 'paid' && costOf({ title: '케이크 사전예약 최대 42% 혜택!', type: '경품·이벤트' }) === 'paid');
ok('무료 응모 판정: 구매·결제·개통은 제외', costOf({ title: '갤럭시 구매·개통 시 네이버페이 5만원 추첨', type: '경품·이벤트' }) === 'paid' && costOf({ title: '출석체크 이벤트', howTo: '앱에서 결제 후 응모' }) === 'paid');
ok('무료 응모 판정: 금액이 제목이면 제외', costOf({ title: '아이스 모찌 4개 10,000원!', type: '경품·이벤트' }) === 'paid');
ok('무료 응모 판정: 무료 추첨·댓글·스탬프는 포함', costOf({ title: '숨은그림 찾기', howTo: '정답 제출' }) === 'free' && costOf({ title: '구독하고 댓글남기고 선물GET' }) === 'free' && costOf({ title: '배움 스탬프 투어' }) === 'free');
ok('무료 응모 판정: 자료의 cost 값 우선', costOf({ title: '연회비 캐시백 이벤트', cost: 'free' }) === 'free' && costOf({ title: '퀴즈 이벤트', cost: 'paid' }) === 'paid');
ok('무료 응모 필터: 작품 공모전은 별도', isFreeEntry(sample[1]) === false && isFreeEntry(sample[0]) === true);
ok('무료 응모 필터: 다른 조건과 조합', filterEvents(sample, { free: true }, fixed).map((e) => e.id).join('') === 'ac' && filterEvents(sample, { free: true, category: '기업' }, fixed).map((e) => e.id).join('') === 'c');
ok('마감임박순 정렬', sortEvents(sample, 'deadline').map((e) => e.id).join('') === 'badc');
ok('최신등록순 정렬', sortEvents(sample, 'recent').map((e) => e.id).join('') === 'cabd');
ok('지난 이벤트는 목록에서 제외', filterEvents([{ ...sample[1], end: '2026-11-20' }], {}, fixed).length === 0);
ok('D-3 하이라이트는 3일 이내만', hotEvents(sample, fixed).map((e) => e.id).join('') === 'b');
const sum = summarize(sample, fixed);
ok('요약: 총계·마감임박·카테고리', sum.total === 4 && sum.soon === 2 && sum.gov === 2 && sum.publicOrg === 1 && sum.corp === 1, JSON.stringify(sum));
ok('요약: 경품 유형 분포', sum.byPrize['상품권·페이'] === 1 && sum.byPrize['현물·전자기기'] === 1 && sum.byPrize['상금·시상'] === 2);

const card = renderCard(sample[1], { now: fixed });
ok('카드에 D-day 배지', card.includes('내일 마감'.slice(0, 2)) && /dd-(hot|soon)/.test(card));
ok('카드에 경품·주최·원문 링크', card.includes('대상 300만원') && card.includes('서울특별시') && card.includes('href="https://example.go.kr/b"'));
ok('카드에 상세 열기·찜·참여 버튼', card.includes('data-open="b"') && card.includes('data-fav="b"') && card.includes('data-done="b"'));
const cardFav = renderCard(sample[0], { now: fixed, saved: new Set(['a']), done: new Set(['a']) });
ok('찜·참여 상태가 카드에 반영', /fav is-on/.test(cardFav) && /done is-on/.test(cardFav) && cardFav.includes('aria-pressed="true"'));
const cardWin = renderCard(sample[2], { now: fixed });
ok('카드에 당첨 인원 배지', cardWin.includes('class="winners"') && cardWin.includes('3명'));
ok('무료 응모 카드에만 무료 배지', renderCard(sample[0], { now: fixed }).includes('chip-free') && !renderCard(sample[1], { now: fixed }).includes('chip-free'));
ok('상세에도 무료 응모 배지', renderDetail(sample[0], { now: fixed }).includes('chip-free') && !renderDetail(sample[1], { now: fixed }).includes('chip-free'));
const row = renderRow(sample[3], { now: fixed });
ok('리스트 행: 제목·발표일 없음·원문', row.includes('class="row') && row.includes('건보 공모전') && row.includes('data-open="d"'));
const spot = renderSpot(sample[1], fixed);
ok('하이라이트 카드', spot.includes('class="spot') && spot.includes('서울 숏폼 공모전') && spot.includes('data-open="b"'));
const detail = renderDetail(sample[0], { now: fixed });
ok('상세: 기간·경품·단계·발표일·당첨 인원', detail.includes('2026.12.2') && detail.includes('온누리상품권 5만원') && detail.includes('<ol class="steps">') && detail.includes('2026.12.10') && detail.includes('4명'));
ok('상세: 컴팩트 원문 버튼', detail.includes('btn-compact') && detail.includes('원문 <span') && detail.includes('href="https://example.go.kr/a"'));
ok('상세: 일정·링크·찜·참여 버튼 한 줄 배치', detail.includes('data-ics="a"') && detail.includes('data-copy="https://example.go.kr/a"') && detail.includes('data-fav="a"') && detail.includes('data-done="a"') && (detail.match(/class="detail-actions"/g) || []).length === 1 && !detail.includes('detail-toggles'));
ok('상세: 응모 채널·참여 난이도 표기', detail.includes('응모 채널') && detail.includes('참여 난이도'));
const ics = icsFor(sample[0], fixed);
ok('ICS: VCALENDAR·마감 일정', ics.startsWith('BEGIN:VCALENDAR') && ics.includes('SUMMARY:[마감] 모두의 광장 개편 퀴즈 이벤트') && ics.includes('DTSTART:20261202T090000Z') && ics.includes('URL:https://example.go.kr/a'));
ok('ICS: 발표일 일정 포함', ics.includes('SUMMARY:[당첨 발표] 모두의 광장 개편 퀴즈 이벤트') && ics.includes('DTSTART:20261210T010000Z'));
ok('ICS: 줄바꿈 CRLF·종료 태그', ics.includes('\r\n') && ics.trimEnd().endsWith('END:VCALENDAR'));
ok('ICS: 마감일 없으면 빈 문자열', icsFor({ id: 'x', title: 'T' }, fixed) === '');
ok('상세: 발표일 없으면 원문 공고 안내', renderDetail(sample[2], { now: fixed }).includes('원문 공고 확인'));
ok('HTML 이스케이프', escapeHtml('<b>"x"</b>') === '&lt;b&gt;&quot;x&quot;&lt;/b&gt;');
ok('날짜 표기', fmtDate('2026-12-06') === '2026.12.6');
ok('응모 형태 값이 정해진 5종', ENTRY_TYPES.every((t) => typeof t === 'string') && ENTRY_TYPES.length === 5);
ok('경품 유형 값이 정해진 4종', PRIZE_TYPES.join(',') === '상품권·페이,기프티콘,현물·전자기기,상금·시상');

/* 4. 빌드 산출물 */
console.log('\n[4] 빌드 산출물');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { cwd: ROOT, env: { ...process.env, SITE_URL: 'https://event.cones.info', TODAY: '2026-11-26' }, stdio: 'pipe' });
const pub = path.join(ROOT, 'public');
ok('public/index.html 생성', fs.existsSync(path.join(pub, 'index.html')));
ok('public/data/events.json 생성', fs.existsSync(path.join(pub, 'data/events.json')));
ok('sitemap.xml 생성', fs.existsSync(path.join(pub, 'sitemap.xml')));
ok('robots.txt 생성', fs.existsSync(path.join(pub, 'robots.txt')));
ok('favicon.svg 생성', fs.existsSync(path.join(pub, 'favicon.svg')));
const indexHtml = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
ok('목록에 검색 입력창', indexHtml.includes('id="q"'));
ok('목록에 주최 필터 4개', (indexHtml.match(/data-group="category"[\s\S]*?<\/div>/)[0].match(/data-value=/g) || []).length === 4);
ok('목록에 응모 형태 필터 6개', (indexHtml.match(/data-group="entry"[\s\S]*?<\/div>/)[0].match(/data-value=/g) || []).length === 6);
ok('목록에 경품 유형 필터 5개', (indexHtml.match(/data-group="prize"[\s\S]*?<\/div>/)[0].match(/data-value=/g) || []).length === 5);
ok('목록에 상태 필터 4개(내 찜·참여완료 포함)', (indexHtml.match(/data-group="status"[\s\S]*?<\/div>/)[0].match(/data-value=/g) || []).length === 4 && indexHtml.includes('내 찜·참여완료'));
ok('목록에 응모 채널 필터 6개', (indexHtml.match(/data-group="channel"[\s\S]*?<\/div>/)[0].match(/data-value=/g) || []).length === 6);
ok('목록에 당첨 규모 필터 4개', (indexHtml.match(/data-group="scale"[\s\S]*?<\/div>/)[0].match(/data-value=/g) || []).length === 4);
ok('목록에 참여 난이도 필터 4개', (indexHtml.match(/data-group="difficulty"[\s\S]*?<\/div>/)[0].match(/data-value=/g) || []).length === 4);
ok('목록에 토스트 알림 영역', indexHtml.includes('id="toast"'));
ok('목록에 🎁 무료 추첨·응모 원클릭 필터', indexHtml.includes('id="quick-free"') && indexHtml.includes('무료 추첨·응모만') && indexHtml.includes('aria-pressed="false"'));
ok('무료 필터 개수 표시 자리', indexHtml.includes('id="quick-free-count"') && indexHtml.includes('quick-note'));
ok('무료 필터 스크립트·스타일 연결', fs.readFileSync(path.join(pub, 'app.js'), 'utf8').includes('quick-free') && fs.readFileSync(path.join(pub, 'lib.mjs'), 'utf8').includes('isFreeEntry') && fs.readFileSync(path.join(pub, 'style.css'), 'utf8').includes('.quick-chip'));
ok('검색·필터 패널은 첫 진입 시 접힌 상태 + 펼치기 바', indexHtml.includes('id="filter-panel-toggle"') && /id="filter-panel"[^>]*\shidden/.test(indexHtml) && indexHtml.includes('검색·필터 펼치기') && indexHtml.includes('aria-expanded="false"'));
ok('펼치기 바 스크립트·스타일 연결', fs.readFileSync(path.join(pub, 'app.js'), 'utf8').includes('filter-panel-toggle') && fs.readFileSync(path.join(pub, 'style.css'), 'utf8').includes('.filter-panel-toggle') && !indexHtml.includes('id="filter-toggle"'));
ok('정적 자산에 배포 해시(?v=) 붙어 캐시가 바로 갱신됨', /\/style\.css\?v=[a-f0-9]{10}/.test(indexHtml) && /\/app\.js\?v=[a-f0-9]{10}/.test(indexHtml) && /\/style\.css\?v=[a-f0-9]{10}/.test(fs.readFileSync(path.join(pub, 'mybox.html'), 'utf8')) && /from '\/lib\.mjs\?v=[a-f0-9]{10}'/.test(fs.readFileSync(path.join(pub, 'app.js'), 'utf8')));
ok('목록에 정렬 선택', indexHtml.includes('id="sort"') && indexHtml.includes('마감임박순') && indexHtml.includes('최신등록순'));
ok('목록에 보기 전환·테마 토글', indexHtml.includes('data-view="list"') && indexHtml.includes('id="theme-toggle"'));
ok('목록에 D-3 하이라이트 영역', indexHtml.includes('id="spot-strip"') && indexHtml.includes('3일 안에 마감'));
ok('자리표시자 없음', !/\{\{[A-Z_]+\}\}/.test(indexHtml));
ok('실제 배포 URL 반영', indexHtml.includes('https://event.cones.info'));
ok('빌드 기본 사이트 URL = event.cones.info', /process\.env\.SITE_URL \|\| 'https:\/\/event\.cones\.info'/.test(fs.readFileSync(path.join(ROOT, 'scripts/build.mjs'), 'utf8')));
ok('public에 eventhouse 문자열 0건', !/eventhouse/i.test(fs.readFileSync(path.join(pub, 'data/events.json'), 'utf8')) && !/eventhouse/i.test(indexHtml) && !/eventhouse/i.test(fs.readFileSync(path.join(pub, 'about.html'), 'utf8')));
ok('소개 페이지에 중계 사이트 배제 원칙', fs.readFileSync(path.join(pub, 'about.html'), 'utf8').includes('중계·목록 사이트는 수집 대상에서 제외'));

const sitemap = fs.readFileSync(path.join(pub, 'sitemap.xml'), 'utf8');
const locs = (sitemap.match(/<loc>/g) || []).length;
ok('sitemap URL 수 = 목록+소개+약관+상세', locs === data.length + 4, `${locs}개`);
ok('robots에 sitemap 주소', fs.readFileSync(path.join(pub, 'robots.txt'), 'utf8').includes('https://event.cones.info/sitemap.xml'));

const built = JSON.parse(fs.readFileSync(path.join(pub, 'data/events.json'), 'utf8'));
ok('빌드 데이터에 dday·status·entryType·prizeType', built.events.every((e) => Number.isFinite(e.dday) && ['진행중', '마감임박'].includes(e.status) && e.entryType && e.prizeType));
ok('빌드 데이터에 무료 응모 판정', built.events.every((e) => e.cost === 'free' || e.cost === 'paid') && built.events.some((e) => e.freeEntry === true) && built.events.some((e) => e.freeEntry === false), JSON.stringify(built.events.filter((e) => e.freeEntry).length));
ok('빌드 데이터에 요약 지표', built.summary && built.summary.total === built.events.length && typeof built.summary.soon === 'number');
const detailFiles = fs.readdirSync(path.join(pub, 'e'));
ok('상세 페이지 수 일치', detailFiles.length === data.length, `${detailFiles.length}개`);
const oneDetail = fs.readFileSync(path.join(pub, 'e', `${data[0].id}.html`), 'utf8');
ok('상세 페이지에 JSON-LD Event', oneDetail.includes('"@type":"Event"'));
ok('상세 페이지에 공식 원문 링크', oneDetail.includes(escapeHtml(data[0].url)) && oneDetail.includes('btn-compact'));
ok('상세 페이지에 구조화 정보(당첨 인원·발표일)', oneDetail.includes('당첨 인원') && oneDetail.includes('발표일'));

/* 4-b. 검증용 고정 날짜(TODAY=2026-11-26)로 만든 public/을 실제 오늘 기준으로 되돌립니다.
   이 단계가 없으면 테스트만 돌려도 배포본의 "확인일"이 11-26에 멈춥니다. */
console.log('\n[4-b] public/을 실제 오늘 기준으로 재빌드');
execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], {
  cwd: ROOT,
  env: { ...process.env, SITE_URL: 'https://event.cones.info', TODAY: '' },
  stdio: 'pipe',
});
const rebuilt = JSON.parse(fs.readFileSync(path.join(pub, 'data/events.json'), 'utf8'));
ok('재빌드 확인일 = 오늘(KST)', rebuilt.updatedAt === TODAY, rebuilt.updatedAt);
ok('재빌드 목록에 마감 지난 이벤트 없음', rebuilt.events.every((e) => e.end >= TODAY));

/* 5. 회원제·보안·비공개 내 응모함 */
console.log('\n[5] 회원제·보안·내 응모함 API');

class MockKV {
  constructor() { this.map = new Map(); }
  async get(key, type) {
    if (!this.map.has(key)) return null;
    const value = this.map.get(key);
    if (type === 'json') { try { return JSON.parse(value); } catch (e) { return null; } }
    return value;
  }
  async put(key, value) { this.map.set(key, String(value)); }
  async delete(key) { this.map.delete(key); }
  async list({ prefix = '', cursor, limit = 1000 } = {}) {
    const names = [...this.map.keys()].filter((k) => k.startsWith(prefix)).sort();
    const start = cursor ? Number(cursor) : 0;
    const slice = names.slice(start, start + limit);
    const done = start + slice.length >= names.length;
    return { keys: slice.map((name) => ({ name })), list_complete: done, cursor: done ? undefined : String(start + slice.length) };
  }
}

const ORIGIN = 'https://event.cones.info';
const kv = new MockKV();
const env = { EVENTPICK_KV: kv, AUTH_SECRET: 'test-auth-secret-0123456789' };

function context(handler, method, path, { body, token, params = {}, origin = ORIGIN, raw } = {}) {
  const headers = new Headers();
  if (body !== undefined) headers.set('content-type', 'application/json');
  if (token) headers.set('cookie', `ep_session=${token}`);
  if (origin) headers.set('origin', origin);
  const request = new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body !== undefined ? (raw || JSON.stringify(body)) : undefined,
  });
  return handler({ request, env, params });
}

function tokenOf(res) {
  const cookie = res.headers.get('set-cookie') || '';
  const m = cookie.match(/ep_session=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/* 5-1. 미인증 차단 */
let res = await context(apiList, 'GET', '/api/submissions', { origin: null });
let payload = await res.json();
ok('미인증 GET /api/submissions → 401', res.status === 401, String(res.status));
ok('401 응답에 응모 내역 없음', payload.ok === false && !('items' in payload) && !('count' in payload));
res = await context(apiImage, 'GET', '/api/submissions/abc/image/0', { origin: null, params: { id: 'abc', idx: '0' } });
ok('미인증 증빙 이미지 → 401', res.status === 401, String(res.status));
res = await context(apiCreate, 'POST', '/api/submissions', { body: { eventName: 'x', appliedAt: '2026-12-04' }, origin: null });
ok('미인증 POST /api/submissions → 401', res.status === 401, String(res.status));
res = await context(apiRemove, 'DELETE', '/api/submissions/abc', { origin: null, params: { id: 'abc' } });
ok('미인증 DELETE → 401', res.status === 401, String(res.status));
res = await context(apiMe, 'GET', '/api/auth/me', { origin: null });
ok('미인증 /api/auth/me → 401', res.status === 401, String(res.status));
res = await context(apiImage, 'GET', '/api/submissions/abc/image/0', { token: 'forged-token', origin: null, params: { id: 'abc', idx: '0' } });
ok('위조 세션 토큰 → 401', res.status === 401, String(res.status));

/* 5-2. 회원가입 */
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'tester1', password: 'short', name: '테스터' } });
ok('약한 비밀번호 가입 → 400', res.status === 400, String(res.status));
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'bad id!', password: 'Passw0rd!2345', name: '테스터' } });
ok('잘못된 아이디 가입 → 400', res.status === 400);
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'tester1', password: 'Passw0rd!2345', name: '테스터', email: 'tester1@example.com' } });
const cookie1 = res.headers.get('set-cookie') || '';
const token1 = tokenOf(res);
ok('회원가입 → 201', res.status === 201, String(res.status));
ok('세션 쿠키 HttpOnly; Secure; SameSite=Lax', /HttpOnly/.test(cookie1) && /Secure/.test(cookie1) && /SameSite=Lax/.test(cookie1) && /Path=\//.test(cookie1), cookie1);
ok('회원가입 응답에 해시·솔트 없음', !/hash|salt|password/i.test(await res.clone().text()));
const storedUser = [...kv.map.entries()].filter(([k]) => k.startsWith('user:')).map(([, v]) => JSON.parse(v))[0];
ok('KV에 비밀번호 원문 없음', !!storedUser && !JSON.stringify(storedUser).includes('Passw0rd!2345'));
ok('비밀번호는 솔트+PBKDF2 해시', !!storedUser.salt && storedUser.hash && storedUser.hash.length === 64 && storedUser.iterations >= 25000, JSON.stringify({ salt: !!storedUser.salt, iterations: storedUser.iterations }));
ok('비밀번호 해시에 서버 비밀키(pepper) 적용', storedUser.pepper === 'hmac-sha256');
ok('다른 AUTH_SECRET으로는 로그인 불가', !(await verifyPasswordWith(storedUser, 'Passw0rd!2345', 'other-secret-0123456789')));
ok('세션 토큰은 KV에 평문 저장 안 함', ![...kv.map.keys()].some((k) => k.includes(token1)) && [...kv.map.keys()].some((k) => k.startsWith('sess:')));
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'TESTER1', password: 'Passw0rd!2345', name: '중복' } });
ok('아이디 중복 가입 → 409', res.status === 409, String(res.status));
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'tester2', password: 'Passw0rd!2345', name: '중복', email: 'tester1@example.com' } });
ok('이메일 중복 가입 → 409', res.status === 409, String(res.status));

/* 5-3. 로그인·세션·로그아웃 */
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'tester1', password: 'wrong-pass-1' } });
ok('틀린 비밀번호 로그인 → 401', res.status === 401, String(res.status));
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'tester1', password: 'Passw0rd!2345' } });
const token2 = tokenOf(res);
ok('로그인 → 200 + 세션 쿠키', res.status === 200 && !!token2, String(res.status));
res = await context(apiMe, 'GET', '/api/auth/me', { token: token2, origin: null });
payload = await res.json();
ok('/api/auth/me가 로그인 사용자 반환', res.status === 200 && payload.user.loginId === 'tester1' && !('hash' in payload.user), JSON.stringify(payload));
res = await context(apiLogout, 'POST', '/api/auth/logout', { token: token2 });
const clearCookie = res.headers.get('set-cookie') || '';
ok('로그아웃 → 쿠키 만료', res.status === 200 && /Max-Age=0/.test(clearCookie), clearCookie);
res = await context(apiMe, 'GET', '/api/auth/me', { token: token2, origin: null });
ok('로그아웃한 토큰 재사용 → 401', res.status === 401, String(res.status));

/* 5-3-1. 세션은 로그인 후 1시간(3,600초)으로 제한 */
ok('SESSION_TTL = 3,600초(1시간)', SESSION_TTL === 3600 && SESSION_TTL_MS === 3600000);
for (const k of [...kv.map.keys()]) if (k.startsWith('sess:')) kv.map.delete(k);
const loginAt = Date.now();
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'tester1', password: 'Passw0rd!2345' } });
const hourToken = tokenOf(res);
const hourCookie = res.headers.get('set-cookie') || '';
const cookieMaxAge = Number((hourCookie.match(/Max-Age=(\d+)/) || [])[1]);
ok('세션 쿠키 Max-Age = 3600', cookieMaxAge === 3600, `${cookieMaxAge}`);
const hourRec = [...kv.map.entries()].filter(([k]) => k.startsWith('sess:')).map(([, v]) => JSON.parse(v));
ok('세션 레코드에 1시간 뒤 만료 시각(expiresAt) 저장', hourRec.length === 1 && Math.abs(hourRec[0].expiresAt - (loginAt + SESSION_TTL_MS)) < 5000, JSON.stringify(hourRec));
res = await context(apiMe, 'GET', '/api/auth/me', { token: hourToken, origin: null });
ok('1시간 안의 세션은 유효', res.status === 200, String(res.status));
// 1시간이 지난 상황: expiresAt 을 과거로 바꾸면 그 세션은 즉시 무효.
const [sessKey] = [...kv.map.keys()].filter((k) => k.startsWith('sess:'));
kv.map.set(sessKey, JSON.stringify({ ...JSON.parse(kv.map.get(sessKey)), expiresAt: Date.now() - 1000 }));
res = await context(apiMe, 'GET', '/api/auth/me', { token: hourToken, origin: null });
ok('1시간이 지난 세션 → 401', res.status === 401, String(res.status));
ok('만료된 세션 키는 KV에서 삭제', !kv.map.has(sessKey));
// 옛 형식(expiresAt 없음) 세션: 만들어진 지 1시간이 지났으면 무효
for (const k of [...kv.map.keys()]) if (k.startsWith('sess:')) kv.map.delete(k);
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'tester1', password: 'Passw0rd!2345' } });
const legacyToken = tokenOf(res);
const [legacyKey] = [...kv.map.keys()].filter((k) => k.startsWith('sess:'));
kv.map.set(legacyKey, JSON.stringify({ userId: JSON.parse(kv.map.get(legacyKey)).userId, createdAt: new Date(Date.now() - 7200 * 1000).toISOString() }));
res = await context(apiMe, 'GET', '/api/auth/me', { token: legacyToken, origin: null });
ok('expiresAt 없는 옛 세션 레코드도 1시간 뒤 만료', res.status === 401, String(res.status));

/* 5-3-2. 뉴스픽 기사 보고 입장 게이트 — 세션당 1회 */
for (const k of [...kv.map.keys()]) if (k.startsWith('sess:')) kv.map.delete(k);
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'tester1', password: 'Passw0rd!2345' } });
const gateToken = tokenOf(res);
res = await context(apiMe, 'GET', '/api/auth/me', { token: gateToken, origin: null });
payload = await res.json();
ok('로그인 직후 gatePassed=false (게이트 표시)', res.status === 200 && payload.gatePassed === false, JSON.stringify({ status: res.status, gatePassed: payload.gatePassed }));
res = await context(apiGate, 'POST', '/api/auth/gate');
ok('비로그인 게이트 저장 → 401', res.status === 401, String(res.status));
res = await context(apiGate, 'POST', '/api/auth/gate', { token: gateToken, origin: 'https://evil.example' });
ok('다른 출처 게이트 저장 → 403', res.status === 403, String(res.status));
res = await context(apiGate, 'POST', '/api/auth/gate', { token: gateToken });
payload = await res.json();
ok('게이트 통과 저장 → 200 gatePassed=true', res.status === 200 && payload.gatePassed === true, `${res.status} ${JSON.stringify(payload)}`);
res = await context(apiMe, 'GET', '/api/auth/me', { token: gateToken, origin: null });
ok('게이트 통과한 세션은 me.gatePassed=true', (await res.json()).gatePassed === true);
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'tester1', password: 'Passw0rd!2345' } });
const gateToken2 = tokenOf(res);
res = await context(apiMe, 'GET', '/api/auth/me', { token: gateToken2, origin: null });
ok('새 로그인(새 세션)은 게이트 다시 표시', (await res.json()).gatePassed === false);
const gateRec = [...kv.map.entries()].filter(([k]) => k.startsWith('sess:')).map(([, v]) => JSON.parse(v)).filter((s) => s.gateAt);
ok('게이트 통과 시각이 세션 레코드에 남고 만료 시각 유지', gateRec.length === 1 && !!gateRec[0].gateAt && gateRec[0].expiresAt > Date.now() && gateRec[0].expiresAt <= Date.now() + SESSION_TTL_MS, JSON.stringify(gateRec));
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'ratelimit', password: 'Passw0rd!2345', name: '제한' } });
const rlToken = tokenOf(res);
ok('로그인 제한 테스트 계정 생성', !!rlToken);
let lastStatus = 0;
for (let i = 0; i < 8; i += 1) {
  res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'ratelimit', password: 'nope-nope-1' } });
  lastStatus = res.status;
}
ok('로그인 8회 실패 → 401', lastStatus === 401, String(lastStatus));
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'ratelimit', password: 'Passw0rd!2345' } });
const rlBody = await res.json();
ok('9번째 시도는 맞는 비밀번호도 429', res.status === 429 && rlBody.error === 'too_many_attempts', String(res.status));
ok('로그인 실패 횟수가 KV에 기록', Number([...kv.map.entries()].find(([k]) => k.startsWith('rl:login:'))?.[1]) >= 8);

/* 5-4. 내 응모함 CRUD·사용자 격리 */
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'alpha1', password: 'Passw0rd!2345', name: '알파' } });
const tokenA = tokenOf(res);
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'beta1', password: 'Passw0rd!2345', name: '베타' } });
const tokenB = tokenOf(res);
ok('사용자 A·B 계정 생성', !!tokenA && !!tokenB);
res = await context(apiCreate, 'POST', '/api/submissions', {
  token: tokenA,
  body: {
    eventName: '테스트 공모전', organizer: '테스트기관', appliedAt: '2026-12-04 07:33',
    status: '응모완료', announceDate: '2026-12-21', url: 'https://example.go.kr/form',
    answer: '첫 줄 답변\n둘째 줄 <script>alert(1)</script>', memo: '테스트 메모',
    images: [{ name: 'a.png', type: 'image/png', data: PNG }, { name: 'b.png', type: 'image/png', data: PNG }],
  },
});
payload = await res.json();
const subId = payload.item && payload.item.id;
ok('응모 내역 생성 → 201', res.status === 201 && !!subId, String(res.status));
ok('생성 응답에 이미지 2장 메타', payload.item.imageCount === 2 && payload.item.images.length === 2);
res = await context(apiList, 'GET', '/api/submissions', { token: tokenA, origin: null });
const listA = await res.json();
const listText = JSON.stringify(listA);
ok('A 목록에 1건', listA.count === 1 && listA.items.length === 1);
ok('목록에 답변 전문·줄바꿈 보존', listA.items[0].answer.includes('첫 줄 답변\n둘째 줄'));
ok('목록 응답에 이미지 원본 데이터 없음', !listText.includes('iVBORw0KGgo') && listA.items[0].imageCount === 2);
res = await context(apiList, 'GET', '/api/submissions', { token: tokenB, origin: null });
const listB = await res.json();
ok('B 목록에는 A 내역이 없음', listB.count === 0, JSON.stringify(listB));
res = await context(apiRead, 'GET', `/api/submissions/${subId}`, { token: tokenB, origin: null, params: { id: subId } });
ok('B가 A 내역 단건 조회 → 404', res.status === 404, String(res.status));
res = await context(apiPatch, 'PATCH', `/api/submissions/${subId}`, { token: tokenB, body: { status: '당첨' }, params: { id: subId } });
ok('B가 A 내역 수정 → 404', res.status === 404, String(res.status));
res = await context(apiRemove, 'DELETE', `/api/submissions/${subId}`, { token: tokenB, params: { id: subId } });
ok('B가 A 내역 삭제 → 404', res.status === 404, String(res.status));
res = await context(apiImage, 'GET', `/api/submissions/${subId}/image/0`, { token: tokenB, origin: null, params: { id: subId, idx: '0' } });
ok('B가 A 증빙 이미지 접근 → 404', res.status === 404, String(res.status));
res = await context(apiImage, 'GET', `/api/submissions/${subId}/image/0`, { token: tokenA, origin: null, params: { id: subId, idx: '0' } });
const bytes = new Uint8Array(await res.arrayBuffer());
ok('A는 자기 증빙 이미지 조회 → 200', res.status === 200 && bytes.length > 50, String(res.status));
ok('이미지 content-type·캐시 금지 헤더', res.headers.get('content-type') === 'image/png' && /no-store/.test(res.headers.get('cache-control') || ''));
res = await context(apiPatch, 'PATCH', `/api/submissions/${subId}`, { token: tokenA, body: { status: '당첨' }, params: { id: subId } });
payload = await res.json();
ok('A가 상태 변경 → 당첨', res.status === 200 && payload.item.status === '당첨', String(res.status));
res = await context(apiPatch, 'PATCH', `/api/submissions/${subId}`, { token: tokenA, body: { status: '이상한상태' }, params: { id: subId } });
ok('없는 상태 값 → 400', res.status === 400);
res = await context(apiCreate, 'POST', '/api/submissions', { token: tokenA, body: { eventName: '', appliedAt: '2026-12-04' } });
ok('이벤트명 없음 → 400', res.status === 400);
res = await context(apiCreate, 'POST', '/api/submissions', { token: tokenA, body: { eventName: 'x', appliedAt: '2026-13-40' } });
ok('잘못된 응모 일시 → 400', res.status === 400);
res = await context(apiCreate, 'POST', '/api/submissions', { token: tokenA, body: { eventName: 'x', appliedAt: '2026-12-04', url: 'javascript:alert(1)' } });
ok('http(s) 아닌 URL → 400', res.status === 400);
res = await context(apiCreate, 'POST', '/api/submissions', { token: tokenA, body: { eventName: 'x', appliedAt: '2026-12-04', images: [1, 2, 3, 4].map((i) => ({ name: `${i}.png`, type: 'image/png', data: PNG })) } });
ok('이미지 4장 → 400', res.status === 400);
res = await context(apiCreate, 'POST', '/api/submissions', { token: tokenA, body: { eventName: 'x', appliedAt: '2026-12-04', images: [{ name: 'x.txt', type: 'text/plain', data: 'aGVsbG8=' }] } });
ok('이미지 아닌 파일 → 400', res.status === 400);
res = await context(apiCreate, 'POST', '/api/submissions', { body: { eventName: 'x', appliedAt: '2026-12-04' }, token: tokenA, origin: 'https://evil.example' });
ok('다른 사이트에서 온 쓰기 요청 → 403', res.status === 403, String(res.status));
res = await context(apiCreate, 'POST', '/api/submissions', { token: tokenA, body: { eventName: 'x', appliedAt: '2026-12-04' }, raw: 'not-json' });
ok('깨진 JSON → 400', res.status === 400);
res = await context(apiRemove, 'DELETE', `/api/submissions/${subId}`, { token: tokenA, params: { id: subId } });
ok('A가 자기 내역 삭제 → 200', res.status === 200);
res = await context(apiList, 'GET', '/api/submissions', { token: tokenA, origin: null });
ok('삭제 후 목록 0건', (await res.json()).count === 0);
ok('삭제 시 증빙 이미지도 KV에서 제거', ![...kv.map.keys()].some((k) => k.startsWith(`img:`) && k.includes(subId)));

/* 5-5. 저장소에 개인정보·응모 데이터가 없는지 */
const scanTargets = [
  'src/index.html', 'src/app.js', 'src/auth-header.js', 'src/mybox.html', 'src/mybox.js', 'src/admin.html', 'src/admin.js',
  'src/privacy.html', 'src/terms.html', 'src/ads.js', 'src/site.js', 'src/ads.txt', 'src/lib.mjs', 'src/style.css',
  'src/newsletter.js',
  'scripts/build.mjs', 'scripts/collect.mjs', 'README.md',
  'server/http.mjs', 'server/auth.mjs', 'server/submissions.mjs', 'server/api.mjs', 'server/oauth.mjs', 'server/admin.mjs',
  'server/newsletter.mjs',
  'functions/_middleware.js', 'functions/api/auth/register.js', 'functions/api/auth/login.js',
  'functions/api/auth/logout.js', 'functions/api/auth/me.js', 'functions/api/auth/providers.js',
  'functions/api/auth/change-password.js', 'functions/api/auth/gate.js',
  'functions/api/auth/google.js', 'functions/api/auth/naver.js', 'functions/api/auth/kakao.js',
  'functions/api/auth/callback/google.js', 'functions/api/auth/callback/naver.js', 'functions/api/auth/callback/kakao.js',
  'functions/api/newsletter/subscribe.js', 'functions/api/newsletter/unsubscribe.js',
  'functions/api/admin/newsletter/subscribers.js',
  'functions/api/admin/newsletter/send.js', 'functions/api/admin/newsletter/status.js', 'functions/api/admin/newsletter/logs.js',
  'functions/api/submissions/index.js',
  'functions/api/submissions/[id].js', 'functions/api/submissions/[id]/image.js',
  'functions/api/submissions/[id]/image/[idx].js',
];
const scanText = scanTargets.map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
ok('코드에 전화번호 없음', !/01[016789][-\s.]?\d{3,4}[-\s.]?\d{4}/.test(scanText));
ok('코드에 개인 이메일 없음', !/[A-Za-z0-9._%+-]+@(gmail|naver|daum|kakao|hanmail|outlook|hotmail|yahoo)\.[A-Za-z.]{2,}/i.test(scanText));
ok('코드에 실제 응모 전문 없음', !/월급방위대|단파방송|생계비 부담 경감을/.test(scanText));
const pubFiles = fs.readdirSync(path.join(ROOT, 'public'), { recursive: true }).map(String);
ok('public에 증빙 스크린샷 없음', !pubFiles.some((f) => /(form_filled|submitted_confirm|event2-submitted|evidence)/i.test(f)), pubFiles.filter((f) => /(form_filled|submitted_confirm|event2-submitted|evidence)/i.test(f)).join(','));

/* 5-6. 내 응모함 빌드 산출물 */
const myboxHtml = fs.readFileSync(path.join(pub, 'mybox.html'), 'utf8');
ok('public/mybox.html 생성', fs.existsSync(path.join(pub, 'mybox.html')));
ok('public/mybox.js 생성', fs.existsSync(path.join(pub, 'mybox.js')));
ok('내 응모함 페이지 noindex', myboxHtml.includes('noindex'));
ok('내 응모함 로그인·목록 UI', myboxHtml.includes('id="login-form"') && myboxHtml.includes('id="subs"') && myboxHtml.includes('id="sub-form"') && myboxHtml.includes('/mybox.js'));
ok('입장 게이트 UI — 제휴·뉴스픽 고지·기사 버튼', myboxHtml.includes('id="gate-view"') && myboxHtml.includes('제휴 · 뉴스픽') && myboxHtml.includes('뉴스픽 기사 보고 입장하기') && myboxHtml.includes('id="gate-article"'));
ok('입장 게이트는 첫 진입에 숨김', /id="gate-view"[^>]*\shidden/.test(myboxHtml));
ok('내 응모함 스크립트가 게이트 API·파트너 기사 사용', (() => { const js = fs.readFileSync(path.join(pub, 'mybox.js'), 'utf8'); return js.includes('/api/auth/gate') && js.includes('/api/partner/news') && js.includes('window.open'); })());
ok('내 응모함은 sitemap에 없음', !sitemap.includes('/mybox'));
ok('목록 상단에 내 응모함 링크', indexHtml.includes('href="/mybox"'));
ok('_headers에 내 응모함 noindex', /\/mybox\*[\s\S]*X-Robots-Tag: noindex/.test(fs.readFileSync(path.join(pub, '_headers'), 'utf8')));

/* 6. 소셜 로그인(OAuth) · 관리자 화면 · 광고·회원제 */
console.log('\n[6] 소셜 로그인·관리자·광고');

function cookiesOf(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie') || ''];
  return list.join('\n');
}
function cookieValue(res, name) {
  const m = cookiesOf(res).match(new RegExp(`${name}=([^;,\n]*)`));
  return m ? decodeURIComponent(m[1]) : '';
}

const bareEnv = { EVENTPICK_KV: kv, AUTH_SECRET: 'test-auth-secret-0123456789' };
ok('OAuth 키가 없으면 세 제공자 모두 미설정', Object.values(providerStatus(bareEnv)).every((v) => v === false));
res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/google`), env: bareEnv }, 'google');
let loc = res.headers.get('location') || '';
ok('키 없는 구글 로그인 → 대기 안내 302', res.status === 302 && loc.includes('/mybox?login=oauth_pending') && loc.includes('provider=google'), `${res.status} ${loc}`);
res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/google?format=json`), env: bareEnv }, 'google');
let payload2 = await res.json();
ok('키 없는 구글 로그인 JSON → 503', res.status === 503 && payload2.error === 'oauth_pending', String(res.status));
res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/google?next=https://evil.example`), env: bareEnv }, 'google');
ok('로그인 후 이동 주소는 /mybox·/admin 만 허용', !(res.headers.get('location') || '').includes('evil.example'));

const oauthEnv = {
  ...bareEnv,
  GOOGLE_CLIENT_ID: 'google-client-id', GOOGLE_CLIENT_SECRET: 'google-client-secret',
  NAVER_CLIENT_ID: 'naver-client-id', NAVER_CLIENT_SECRET: 'naver-client-secret',
  KAKAO_CLIENT_ID: 'kakao-client-id',
};
ok('키를 넣으면 제공자 3종 모두 설정됨', Object.values(providerStatus(oauthEnv)).every(Boolean));

res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/google?next=/admin`), env: oauthEnv }, 'google');
loc = res.headers.get('location') || '';
const oauthState = new URL(loc).searchParams.get('state');
ok('구글 로그인 시작 → accounts.google.com 302', res.status === 302 && loc.startsWith('https://accounts.google.com/o/oauth2/v2/auth'), loc.slice(0, 70));
ok('구글 redirect_uri = 이벤트픽 콜백', new URL(loc).searchParams.get('redirect_uri') === `${ORIGIN}/api/auth/callback/google`);
ok('상태 쿠키 HttpOnly·SameSite=Lax + /admin 복귀 표시', /HttpOnly/.test(cookiesOf(res)) && /SameSite=Lax/.test(cookiesOf(res)) && parseStateCookie(cookieValue(res, STATE_COOKIE)).next === '/admin');

const realFetch = globalThis.fetch;
function mockFetch(routes) {
  globalThis.fetch = async (url) => {
    const target = String(url);
    for (const [key, value] of Object.entries(routes)) {
      if (target.includes(key)) return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  };
}
function callbackRequest(provider, state, nextCode = 'm') {
  return new Request(`${ORIGIN}/api/auth/callback/${provider}?code=test-code&state=${state}`, {
    headers: { cookie: `${STATE_COOKIE}=${state}.${nextCode}` },
  });
}

mockFetch({
  'oauth2.googleapis.com/token': { access_token: 'google-access-token' },
  'openidconnect.googleapis.com': { sub: 'g-100', name: '구글테스터', email: 'gtest@example.com', picture: 'https://example.com/p.png' },
});
let cb = await oauthCallback({ request: callbackRequest('google', oauthState, 'a'), env: oauthEnv }, 'google');
const googleToken = cookieValue(cb, 'ep_session');
ok('구글 콜백 → /admin 복귀 + 세션 쿠키', cb.status === 302 && (cb.headers.get('location') || '').startsWith('/admin?login=joined') && !!googleToken, `${cb.status} ${cb.headers.get('location')}`);
const googleProfile = JSON.parse(kv.map.get('USER:google:g-100') || 'null');
ok('USER:google:<id> 프로필 자동 생성', !!googleProfile && googleProfile.provider === 'google' && googleProfile.sub === 'g-100' && googleProfile.name === '구글테스터');
const googleUser = JSON.parse(kv.map.get(`user:${googleProfile && googleProfile.id}`) || 'null');
ok('소셜 회원은 비밀번호 해시를 갖지 않음', !!googleUser && !googleUser.hash && googleUser.provider === 'google');
res = await context(apiMe, 'GET', '/api/auth/me', { token: googleToken, origin: null });
let socialMe = await res.json();
ok('소셜 세션으로 /api/auth/me 200', res.status === 200 && socialMe.user.provider === 'google' && socialMe.user.role === 'member', JSON.stringify(socialMe));
res = await context(apiList, 'GET', '/api/submissions', { token: googleToken, origin: null });
ok('새 소셜 회원의 내 응모함은 비어 있음', (await res.json()).count === 0);
res = await context(apiMe, 'GET', '/api/auth/me', { origin: null });
ok('소셜 로그인 전에는 /api/auth/me 401', res.status === 401);

const usersBefore = [...kv.map.keys()].filter((k) => k.startsWith('user:')).length;
res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/google`), env: oauthEnv }, 'google');
const secondState = new URL(res.headers.get('location')).searchParams.get('state');
cb = await oauthCallback({ request: callbackRequest('google', secondState), env: oauthEnv }, 'google');
ok('같은 구글 계정 재로그인 시 회원이 늘지 않음', [...kv.map.keys()].filter((k) => k.startsWith('user:')).length === usersBefore);
ok('재로그인은 /mybox 로 복귀·login=ok', (cb.headers.get('location') || '').startsWith('/mybox?login=ok'));

mockFetch({
  'oauth2.googleapis.com/token': { access_token: 'google-access-token' },
  'openidconnect.googleapis.com': { sub: 'g-200', name: '관리자소셜', email: 'boss@example.com' },
});
const adminSocialEnv = { ...oauthEnv, ADMIN_EMAILS: 'boss@example.com' };
res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/google`), env: adminSocialEnv }, 'google');
const bossState = new URL(res.headers.get('location')).searchParams.get('state');
cb = await oauthCallback({ request: callbackRequest('google', bossState), env: adminSocialEnv }, 'google');
const bossToken = cookieValue(cb, 'ep_session');
res = await context(apiMe, 'GET', '/api/auth/me', { token: bossToken, origin: null });
payload2 = await res.json();
ok('ADMIN_EMAILS 로 지정한 소셜 계정은 관리자', res.status === 200 && payload2.user.role === 'admin', JSON.stringify(payload2.user || {}));

mockFetch({
  'nid.naver.com/oauth2.0/token': { access_token: 'naver-access-token' },
  'openapi.naver.com': { resultcode: '00', response: { id: 'n-7', name: '네이버테스터', email: '', profile_image: '' } },
});
res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/naver`), env: oauthEnv }, 'naver');
loc = res.headers.get('location') || '';
const naverState = new URL(loc).searchParams.get('state');
ok('네이버 로그인 시작 → nid.naver.com 302', res.status === 302 && loc.startsWith('https://nid.naver.com/oauth2.0/authorize'));
cb = await oauthCallback({ request: callbackRequest('naver', naverState), env: oauthEnv }, 'naver');
ok('네이버 콜백 → /mybox 복귀', (cb.headers.get('location') || '').startsWith('/mybox?login=joined'));
const naverProfile = JSON.parse(kv.map.get('USER:naver:n-7') || 'null');
ok('네이버 프로필(id)로 회원 저장', !!naverProfile && naverProfile.name === '네이버테스터');

mockFetch({
  'kauth.kakao.com/oauth/token': { access_token: 'kakao-access-token' },
  'kapi.kakao.com': { id: 98765, kakao_account: { email: 'kakao@example.com', profile: { nickname: '카카오테스터' } } },
});
res = await startOAuth({ request: new Request(`${ORIGIN}/api/auth/kakao`), env: oauthEnv }, 'kakao');
loc = res.headers.get('location') || '';
const kakaoState = new URL(loc).searchParams.get('state');
ok('카카오 로그인 시작 → kauth.kakao.com 302', res.status === 302 && loc.startsWith('https://kauth.kakao.com/oauth/authorize'));
cb = await oauthCallback({ request: callbackRequest('kakao', kakaoState), env: oauthEnv }, 'kakao');
ok('카카오 콜백 → /mybox 복귀', (cb.headers.get('location') || '').startsWith('/mybox?login=joined'));
const kakaoProfile = JSON.parse(kv.map.get('USER:kakao:98765') || 'null');
ok('카카오 프로필(회원번호)로 회원 저장', !!kakaoProfile && kakaoProfile.name === '카카오테스터');

res = await oauthCallback({ request: new Request(`${ORIGIN}/api/auth/callback/google?code=x&state=forged`, { headers: { cookie: `${STATE_COOKIE}=other.m` } }), env: oauthEnv }, 'google');
ok('state 가 다른 콜백은 거부(bad_state)', (res.headers.get('location') || '').includes('login=bad_state'));
res = await oauthCallback({ request: new Request(`${ORIGIN}/api/auth/callback/naver?error=access_denied`, { headers: { cookie: `${STATE_COOKIE}=x.m` } }), env: oauthEnv }, 'naver');
ok('사용자가 취소한 콜백 → cancelled 안내', (res.headers.get('location') || '').includes('login=cancelled'));
globalThis.fetch = realFetch;

/* 6-2. 관리자 API */
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'hijun67', password: 'Passw0rd!2345', name: '전한일' } });
const adminToken = tokenOf(res);
res = await context(apiMe, 'GET', '/api/auth/me', { token: adminToken, origin: null });
const adminMe = await res.json();
ok('주인 계정 hijun67 은 관리자 역할', res.status === 200 && adminMe.user.role === 'admin', JSON.stringify(adminMe.user || {}));
const adminUserId = adminMe.user.id;

res = await context(apiAdminOverview, 'GET', '/api/admin/overview', { origin: null });
ok('미로그인 /api/admin/overview → 401', res.status === 401, String(res.status));
res = await context(apiAdminMembers, 'GET', '/api/admin/members', { origin: null });
ok('미로그인 /api/admin/members → 401', res.status === 401);
res = await context(apiAdminSubs, 'GET', '/api/admin/submissions', { origin: null });
ok('미로그인 /api/admin/submissions → 401', res.status === 401);
res = await context(apiAdminImage, 'GET', '/api/admin/image?userId=x&id=y&idx=0', { origin: null });
ok('미로그인 /api/admin/image → 401', res.status === 401);
res = await context(apiAdminSettings, 'POST', '/api/admin/settings', { origin: null, body: { adsEnabled: false } });
ok('미로그인 관리자 설정 변경 → 401', res.status === 401);
res = await context(apiAdminOverview, 'GET', '/api/admin/overview', { token: tokenA, origin: null });
ok('일반 회원 /api/admin/overview → 403', res.status === 403, String(res.status));
res = await context(apiAdminMembers, 'GET', '/api/admin/members', { token: tokenA, origin: null });
ok('일반 회원 회원 목록 → 403', res.status === 403);

res = await context(apiAdminOverview, 'GET', '/api/admin/overview', { token: adminToken, origin: null });
payload2 = await res.json();
ok('관리자 overview → 200', res.status === 200, String(res.status));
ok('overview 회원·응모 수', payload2.stats.members >= 5 && payload2.stats.admins >= 1, JSON.stringify(payload2.stats));
ok('overview 에 소셜 제공자 상태', payload2.providers && typeof payload2.providers.google === 'boolean');
ok('overview 최근 응모에 답변 전문 없음', Array.isArray(payload2.recent) && payload2.recent.every((r) => !('answer' in r)));

res = await context(apiAdminMembers, 'GET', '/api/admin/members', { token: adminToken, origin: null });
let members = (await res.json()).members;
ok('회원 목록에 주인 계정(고정 관리자)', members.some((m) => m.loginId === 'hijun67' && m.role === 'admin' && m.roleSource === 'owner'), JSON.stringify(members.map((m) => [m.loginId, m.role, m.roleSource])));
ok('회원 목록에 이메일·응모 건수', members.every((m) => 'email' in m && 'submissions' in m));

res = await context(apiCreate, 'POST', '/api/submissions', { token: adminToken, body: { eventName: '관리자 증빙 테스트', appliedAt: '2026-12-05', images: [{ name: 'e.png', type: 'image/png', data: PNG }] } });
const adminSubId = (await res.json()).item.id;
res = await context(apiAdminImage, 'GET', `/api/admin/image?userId=${encodeURIComponent(adminUserId)}&id=${encodeURIComponent(adminSubId)}&idx=0`, { token: adminToken, origin: null });
const adminImageBytes = new Uint8Array(await res.arrayBuffer());
ok('관리자는 임의 회원의 증빙 이미지 조회 200', res.status === 200 && adminImageBytes.length > 50, String(res.status));
res = await context(apiAdminImage, 'GET', `/api/admin/image?userId=${encodeURIComponent(adminUserId)}&id=${encodeURIComponent(adminSubId)}&idx=0`, { token: tokenA, origin: null });
ok('일반 회원은 관리자 이미지 API 403', res.status === 403);
res = await context(apiAdminSubs, 'GET', '/api/admin/submissions', { token: adminToken, origin: null });
payload2 = await res.json();
ok('전체 응모 현황에 회원별 기록', payload2.items.some((r) => r.userId === adminUserId && r.ownerName === '전한일'));
ok('응모 목록 응답에 증빙 원본 데이터 없음', !JSON.stringify(payload2).includes('iVBORw0KGgo'));
res = await context(apiAdminSub, 'GET', `/api/admin/submission?userId=${encodeURIComponent(adminUserId)}&id=${encodeURIComponent(adminSubId)}`, { token: adminToken, origin: null });
ok('응모 단건 상세(관리자) 200', res.status === 200 && (await res.json()).item.eventName === '관리자 증빙 테스트');
res = await context(apiAdminSub, 'GET', `/api/admin/submission?userId=${encodeURIComponent(adminUserId)}&id=${encodeURIComponent(adminSubId)}`, { token: tokenA, origin: null });
ok('일반 회원 응모 단건 상세 → 403', res.status === 403);

const betaId = members.find((m) => m.loginId === 'beta1').id;
res = await context(apiAdminRole, 'POST', '/api/admin/role', { token: adminToken, body: { userId: betaId, role: 'admin' } });
ok('관리자가 회원을 관리자로 지정 → 200', res.status === 200 && (await res.json()).member.role === 'admin');
res = await context(apiMe, 'GET', '/api/auth/me', { token: tokenB, origin: null });
ok('지정된 회원은 관리자 역할로 바뀜', (await res.json()).user.role === 'admin');
res = await context(apiAdminOverview, 'GET', '/api/admin/overview', { token: tokenB, origin: null });
ok('새 관리자는 overview 200', res.status === 200);
res = await context(apiAdminRole, 'POST', '/api/admin/role', { token: adminToken, body: { userId: betaId, role: 'member' } });
ok('관리자 권한 해제 → 200', res.status === 200);
res = await context(apiAdminOverview, 'GET', '/api/admin/overview', { token: tokenB, origin: null });
ok('해제된 회원은 다시 403', res.status === 403);
res = await context(apiAdminRole, 'POST', '/api/admin/role', { token: adminToken, body: { userId: adminUserId, role: 'member' } });
ok('주인 계정 권한은 해제 불가(400)', res.status === 400);
res = await context(apiAdminRole, 'POST', '/api/admin/role', { token: tokenA, body: { userId: betaId, role: 'admin' } });
ok('일반 회원은 권한 변경 불가(403)', res.status === 403);

res = await context(apiAdminSettings, 'GET', '/api/admin/settings', { token: adminToken, origin: null });
payload2 = await res.json();
ok('관리자 설정 기본값(광고 켜짐)', res.status === 200 && payload2.settings.adsEnabled === true && payload2.client === ADSENSE_CLIENT);
res = await context(apiAdminSettings, 'POST', '/api/admin/settings', { token: adminToken, body: { adsEnabled: false, adSlots: { top: '1234567890', mid: 'abc', detail: '' } } });
payload2 = await res.json();
ok('광고 설정 저장·슬롯 검증', res.status === 200 && payload2.settings.adsEnabled === false && payload2.settings.adSlots.top === '1234567890' && payload2.settings.adSlots.mid === '', JSON.stringify(payload2.settings));
res = await context(apiSiteSettings, 'GET', '/api/site/settings', { origin: null });
const siteSettingsText = await res.text();
payload2 = JSON.parse(siteSettingsText);
ok('공개 /api/site/settings 에 광고 상태·슬롯', res.status === 200 && payload2.adsEnabled === false && payload2.adSlots.top === '1234567890');
ok('공개 설정 응답에 비밀값 없음', !/secret/i.test(siteSettingsText));
res = await context(apiAdminSettings, 'POST', '/api/admin/settings', { token: tokenA, body: { adsEnabled: true } });
ok('일반 회원은 광고 설정 변경 403', res.status === 403);

res = await context(apiContact, 'POST', '/api/contact', { body: { name: '문의자', email: 'q@example.com', message: '내 계정과 응모 기록 삭제를 요청합니다.' } });
ok('문의 접수 → 201', res.status === 201, String(res.status));
res = await context(apiContact, 'POST', '/api/contact', { body: { name: '봇', email: '', message: '스팸 스팸 스팸', website: 'http://spam.example' } });
ok('허니팟 문의는 조용히 무시', res.status === 200);
res = await context(apiContact, 'POST', '/api/contact', { body: { message: '짧음' } });
ok('짧은 문의 → 400', res.status === 400);
res = await context(apiContact, 'POST', '/api/contact', { body: { message: '이메일 형식 오류 테스트', email: 'not-an-email' } });
ok('잘못된 이메일 → 400', res.status === 400);
res = await context(apiAdminContacts, 'GET', '/api/admin/contacts', { token: adminToken, origin: null });
payload2 = await res.json();
ok('관리자 문의 목록에 1건(허니팟 제외)', res.status === 200 && payload2.count === 1 && payload2.items[0].message.includes('삭제를 요청'), JSON.stringify(payload2.count));
res = await context(apiAdminContacts, 'GET', '/api/admin/contacts', { origin: null });
ok('미로그인 문의 목록 → 401', res.status === 401);

/* 6-3. 광고·약관·관리자 정적 산출물 */
console.log('\n[6-3] 광고·약관·관리자 산출물');
const adsTxt = fs.readFileSync(path.join(pub, 'ads.txt'), 'utf8').trim();
ok('ads.txt 게시자 ID', adsTxt.includes('google.com, pub-9904013117542370, DIRECT, f08c47fec0942fa0'), adsTxt);
ok('ads.txt 인증 기관 ID 16자', /^google\.com, pub-\d{16}, DIRECT, f08c47fec0942fa0$/m.test(adsTxt));
const privacyHtml = fs.readFileSync(path.join(pub, 'privacy.html'), 'utf8');
ok('개인정보처리방침 생성', privacyHtml.includes('개인정보처리방침') && privacyHtml.includes('Google AdSense') && privacyHtml.includes('ep_session'));
ok('개인정보처리방침에 문의 접수 폼', privacyHtml.includes('id="contact-form"') && privacyHtml.includes('/api/contact'));
ok('개인정보처리방침에 맞춤형 광고 끄기 안내', privacyHtml.includes('adssettings.google.com'));
const termsHtml = fs.readFileSync(path.join(pub, 'terms.html'), 'utf8');
ok('이용약관 생성', termsHtml.includes('이용약관') && termsHtml.includes('응모를 대신하지 않습니다'));
ok('약관·방침에 자리표시자 없음', !/\{\{[A-Z_]+\}\}/.test(privacyHtml + termsHtml));
const adminHtmlOut = fs.readFileSync(path.join(pub, 'admin.html'), 'utf8');
ok('관리자 페이지·스크립트 생성', fs.existsSync(path.join(pub, 'admin.js')) && adminHtmlOut.includes('/admin.js'));
ok('관리자 페이지 noindex', adminHtmlOut.includes('noindex'));
ok('관리자 페이지에 회원 데이터 없음', !adminHtmlOut.includes('s_') && !adminHtmlOut.includes('Passw0rd'));
ok('관리자 로그인·대시보드 UI', adminHtmlOut.includes('id="admin-login-form"') && adminHtmlOut.includes('id="admin-stats"') && adminHtmlOut.includes('data-panel="settings"'));
ok('관리자 소셜 로그인도 구글·카카오 2종(네이버 제거)', adminHtmlOut.includes('/api/auth/google?next=/admin') && adminHtmlOut.includes('/api/auth/kakao?next=/admin') && !adminHtmlOut.includes('/api/auth/naver'));
ok('목록에 애드센스 스크립트·광고 자리', indexHtml.includes('ca-pub-9904013117542370') && indexHtml.includes('adsbygoogle.js') && indexHtml.includes('class="ad-slot'));
ok('모든 공개 페이지 head 에 애드센스 계정 메타', ['index.html', 'about.html', 'privacy.html', 'terms.html', 'mybox.html'].every((f) => fs.readFileSync(path.join(pub, f), 'utf8').includes('<meta name="google-adsense-account" content="ca-pub-9904013117542370"')));
ok('목록 canonical·og:url 이 event.cones.info', indexHtml.includes('<link rel="canonical" href="https://event.cones.info/"') && indexHtml.includes('<meta property="og:url" content="https://event.cones.info/"'));
ok('ads.txt 를 text/plain 으로 서비스', /\/ads\.txt[\s\S]*Content-Type: text\/plain/.test(fs.readFileSync(path.join(pub, '_headers'), 'utf8')));
ok('목록 푸터에 개인정보·약관 링크', indexHtml.includes('href="/privacy"') && indexHtml.includes('href="/terms"'));
const liveFirst = rebuilt.events[0];
const detailNow = fs.readFileSync(path.join(pub, 'e', `${liveFirst.id}.html`), 'utf8');
ok('상세 페이지에 광고 자리·관리자 아이콘', detailNow.includes('data-ad="detail"') && detailNow.includes('class="admin-link"'));
ok('상세 페이지 canonical·og:url = event.cones.info/e/…', detailNow.includes(`<link rel="canonical" href="https://event.cones.info/e/${liveFirst.id}"`) && detailNow.includes(`<meta property="og:url" content="https://event.cones.info/e/${liveFirst.id}"`) && detailNow.includes('<meta property="og:title"'));
ok('상세 페이지에도 애드센스 계정 메타', detailNow.includes('<meta name="google-adsense-account" content="ca-pub-9904013117542370"'));
ok('모든 공개 페이지에 관리자 아이콘(aria-label)', ['index.html', 'mybox.html', 'about.html', 'privacy.html', 'terms.html'].every((f) => /class="admin-link"[^>]*aria-label="관리자"/.test(fs.readFileSync(path.join(pub, f), 'utf8'))));
ok('관리자 링크는 보이는 글자 없이 아이콘만', !/class="admin-link"[^>]*>[^<]*관리자/.test(fs.readFileSync(path.join(pub, 'index.html'), 'utf8')));
ok('_headers 에 /admin noindex', /\/admin\*[\s\S]*X-Robots-Tag: noindex/.test(fs.readFileSync(path.join(pub, '_headers'), 'utf8')));
ok('robots.txt 가 /admin·/mybox 를 막음', (() => { const r = fs.readFileSync(path.join(pub, 'robots.txt'), 'utf8'); return r.includes('Disallow: /admin') && r.includes('Disallow: /mybox'); })());
const sitemapOut = fs.readFileSync(path.join(pub, 'sitemap.xml'), 'utf8');
ok('sitemap 에 개인정보·약관 포함', sitemapOut.includes(`${'https://event.cones.info'}/privacy`) && sitemapOut.includes('https://event.cones.info/terms'));
ok('sitemap 에 관리자·내 응모함 없음', !sitemapOut.includes('/admin') && !sitemapOut.includes('/mybox'));
const myboxOut = fs.readFileSync(path.join(pub, 'mybox.html'), 'utf8');
ok('내 응모함 소셜 로그인은 구글·카카오 2종(네이버 버튼 제거)', ['google', 'kakao'].every((p) => myboxOut.includes(`/api/auth/${p}?next=/mybox`)) && !myboxOut.includes('/api/auth/naver') && !myboxOut.includes('네이버로'));
ok('내 응모함 noindex 유지', myboxOut.includes('noindex'));

/* 6-4. 상단 헤더 로그인·회원가입 버튼 (항상 맨 위) */
console.log('\n[6-4] 상단 헤더 로그인·회원가입');
const headerPages = {
  '목록': indexHtml,
  '소개': fs.readFileSync(path.join(pub, 'about.html'), 'utf8'),
  '개인정보처리방침': privacyHtml,
  '이용약관': termsHtml,
  '내 응모함': myboxOut,
  '상세': detailNow,
  '404': fs.readFileSync(path.join(pub, '404.html'), 'utf8'),
};
const inTopbar = (html) => {
  const top = html.indexOf('<header class="topbar">');
  const end = html.indexOf('</header>', top);
  return top >= 0 && end > top ? html.slice(top, end) : '';
};
for (const [label, html] of Object.entries(headerPages)) {
  const bar = inTopbar(html);
  ok(`${label}: 상단 헤더 안에 계정 영역`, bar.includes('id="top-auth"'), label);
  ok(`${label}: 비로그인 상태 기본값(로그인·회원가입 먼저 보임)`, /id="top-auth"[^>]*data-auth="guest"/.test(bar));
  ok(`${label}: 로그인 버튼 → /mybox 로그인 화면`, /class="auth-btn auth-login" href="\/mybox\?mode=login" data-auth-guest>로그인</.test(bar));
  ok(`${label}: 회원가입 버튼 → 회원가입 탭`, /class="auth-btn auth-signup" href="\/mybox\?mode=register" data-auth-guest>회원가입</.test(bar));
  ok(`${label}: 로그인 뒤 이름·내 응모함·로그아웃`, bar.includes('data-auth-name') && bar.includes('auth-mybox') && bar.includes('data-auth-logout'));
  ok(`${label}: 계정 영역 스크립트 로드`, html.includes('/auth-header.js'));
  if (label !== '404') ok(`${label}: 푸터 관리자 아이콘 유지`, html.includes('class="admin-link"') && html.includes('href="/admin"'));
}
ok('로그인·회원가입은 본문(hero)보다 앞·헤더 안', (() => {
  const i = indexHtml.indexOf('id="top-auth"');
  const hero = indexHtml.indexOf('<main class="page">');
  return i > 0 && hero > i;
})());
ok('auth-header.js 생성·회원 전용 요소는 hidden', (() => {
  if (!fs.existsSync(path.join(pub, 'auth-header.js'))) return false;
  const js = fs.readFileSync(path.join(pub, 'auth-header.js'), 'utf8');
  const bar = inTopbar(indexHtml);
  return js.includes('/api/auth/me') && js.includes('/api/auth/logout') && (bar.match(/data-auth-member hidden/g) || []).length === 3;
})());
ok('모바일(760px)에서 헤더 보기 전환 대신 결과 줄로 이동', (() => {
  const css = fs.readFileSync(path.join(pub, 'style.css'), 'utf8');
  return /\.view-toggle-inline \{ display: none; \}/.test(css)
    && /@media \(max-width: 760px\)[\s\S]*\.view-toggle-header \{ display: none; \}/.test(css)
    && /@media \(max-width: 760px\)[\s\S]*\.view-toggle-inline \{ display: inline-flex; \}/.test(css)
    && indexHtml.includes('view-toggle-inline');
})());
ok('모바일에서 내 응모함 글자는 아이콘으로 축약', /@media \(max-width: 760px\)[\s\S]*\.auth-mybox-text \{ display: none; \}/.test(fs.readFileSync(path.join(pub, 'style.css'), 'utf8')));
ok('내 응모함 로그인 화면이 ?mode=register 를 읽음', fs.readFileSync(path.join(pub, 'mybox.js'), 'utf8').includes("get('mode')"));
ok('목록에서 옛 계정칩 스크립트 제거(중복 요청 없음)', !fs.readFileSync(path.join(pub, 'app.js'), 'utf8').includes('loadAccountChip'));

/* 6-5. 뉴스픽 파트너스(pn=661) 네이티브 카드 */
console.log('\n[6-5] 뉴스픽 파트너스 네이티브 카드');
const partnerLib = await import('../functions/api/partner/_lib.js');
const partnerUi = await import('../src/partner.js');
const origLink = 'https://m.newspic.kr/view.html?nid=2026121107390010497&pn=293';
const merged = partnerLib.mergePartnerUrl(origLink);
ok('파트너 링크: 본인 코드 pn=661 로 덮어씀', merged.includes('pn=661') && !merged.includes('pn=293'));
ok('파트너 링크: 추적 파라미터 3종', merged.includes('lcp=v9sIx86b') && merged.includes('cp=H0cKa48w') && merged.includes('utm_source=np260905v9sIx86b'));
ok('파트너 링크: nid 유지·utm_medium', merged.includes('nid=2026121107390010497') && merged.includes('utm_medium=affiliate'));
ok('파트너 링크: 뉴스픽이 아니면 그대로', partnerLib.mergePartnerUrl('https://example.com/a?pn=1') === 'https://example.com/a?pn=1');
const sampleNp = `<ul><li><a href="/view.html?nid=111&pn=293"><img src="https://img.newspic.kr/a.jpg" /><p class="heading">샘플 기사 제목 하나입니다</p><h2>출처 12.11</h2></a></li>`
  + `<li><a href="/view.html?nid=222&pn=149"><p class="heading">두 번째 샘플 기사 제목</p></a></li></ul>`;
const parsedNp = partnerLib.parseNewspicHtml(sampleNp, { limit: 5 });
ok('뉴스픽 HTML 파싱: 제목·링크·이미지', parsedNp.length === 2 && parsedNp[0].title === '샘플 기사 제목 하나입니다' && parsedNp[0].image === 'https://img.newspic.kr/a.jpg' && parsedNp[1].link.includes('nid=222'));
const cardsNp = partnerLib.toPartnerArticles(parsedNp, { limit: 5 });
ok('카드용 가공: 파트너 링크·중복 제거', cardsNp.length === 2 && cardsNp.every((a) => a.url.includes('pn=661') && a.url.includes('lcp=')) && new Set(cardsNp.map((a) => a.nid)).size === 2);
ok('카드용 가공: 짧은 제목·외부 링크 제외', partnerLib.toPartnerArticles([{ title: '짧음', link: 'https://m.newspic.kr/view.html?nid=1' }, { title: '충분히 긴 제목입니다', link: 'https://example.com/x' }]).length === 0);
ok('카드 삽입 위치: 10·22·34 (최대 3장)', partnerUi.partnerInsertPositions(209, 10).join(',') === '10,22,34');
ok('카드 삽입 위치: 이벤트가 적으면 0장', partnerUi.partnerInsertPositions(10, 10).length === 0 && partnerUi.partnerInsertPositions(11, 10).join(',') === '10');
ok('카드 삽입 위치: 기사 수만큼만', partnerUi.partnerInsertPositions(209, 1).join(',') === '10' && partnerUi.partnerInsertPositions(209, 0).length === 0);
const cardHtml = partnerUi.partnerCardHtml({ title: '<b>제목</b>', url: merged, summary: '요약', image: 'https://img.newspic.kr/a.jpg' });
ok('카드 HTML: 배지·새 창·스폰서 표시', cardHtml.includes('추천 이슈') && cardHtml.includes('제휴') && cardHtml.includes('target="_blank"') && cardHtml.includes('rel="sponsored noopener noreferrer"'));
ok('카드 HTML: pn=661 링크·이스케이프', cardHtml.includes('pn=661') && cardHtml.includes('&lt;b&gt;') && !cardHtml.includes('<b>제목</b>'));
ok('카드 HTML: 뉴스픽 아닌 링크는 그리지 않음', partnerUi.partnerCardHtml({ title: '충분히 긴 제목입니다', url: 'https://example.com/x' }) === '');
ok('파트너 API·클라이언트 파일 배포본 포함', fs.existsSync(path.join(ROOT, 'functions/api/partner/news.js')) && fs.existsSync(path.join(pub, 'partner.js')));
ok('목록 스크립트가 카드 모듈·API 사용', /['"]\/partner\.js(\?v=[a-f0-9]+)?['"]/.test(fs.readFileSync(path.join(pub, 'app.js'), 'utf8')) && fs.readFileSync(path.join(pub, 'partner.js'), 'utf8').includes('/api/partner/news'));
ok('카드 스타일·제휴 고지 포함', fs.readFileSync(path.join(pub, 'style.css'), 'utf8').includes('.pn-card') && indexHtml.includes('뉴스픽 파트너스 제휴 링크') && fs.readFileSync(path.join(pub, 'about.html'), 'utf8').includes('추천 이슈'));
ok('카드가 이벤트 필터·검색 로직을 건드리지 않음', !fs.readFileSync(path.join(pub, 'partner.js'), 'utf8').includes('filterEvents'));

/* 7. 비밀번호 변경 */
console.log('\n[7] 비밀번호 변경 API·화면');

const PW_BODY = (currentPassword, newPassword, confirmPassword) => ({ currentPassword, newPassword, confirmPassword });

/* 7-1. 미인증·소셜 전용 계정 */
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
  body: PW_BODY('Passw0rd!2345', 'NewPassw0rd!234', 'NewPassw0rd!234'), origin: null,
});
ok('미로그인 비밀번호 변경 → 401', res.status === 401, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
  body: PW_BODY('Passw0rd!2345', 'NewPassw0rd!234', 'NewPassw0rd!234'), token: 'forged-token', origin: null,
});
ok('위조 세션으로 비밀번호 변경 → 401', res.status === 401, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
  token: googleToken, body: PW_BODY('anything1', 'NewPassw0rd!234', 'NewPassw0rd!234'),
});
payload2 = await res.json();
ok('소셜 전용 회원 비밀번호 변경 → 400 social_account', res.status === 400 && payload2.error === 'social_account', `${res.status} ${JSON.stringify(payload2.error || '')}`);
ok('소셜 회원 레코드는 그대로(해시 없음)', !JSON.parse(kv.map.get(`user:${googleProfile.id}`)).hash);

/* 7-2. 아이디·비밀번호 회원 */
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'pwuser1', password: 'Passw0rd!2345', name: '비번테스터' } });
const pwToken = tokenOf(res);
const pwUserId = kv.map.get('login:pwuser1');
const pwUserBefore = JSON.parse(kv.map.get(`user:${pwUserId}`) || 'null');
ok('비밀번호 변경 테스트 계정 생성', !!pwToken && !!pwUserBefore && pwUserBefore.loginId === 'pwuser1');

res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
  token: pwToken, body: PW_BODY('wrong-current-1', 'NewPassw0rd!234', 'NewPassw0rd!234'),
});
payload2 = await res.json();
ok('현재 비밀번호 오입력 → 400 invalid_current_password', res.status === 400 && payload2.error === 'invalid_current_password', `${res.status} ${payload2.error || ''}`);
ok('오입력 시 KV 비밀번호 그대로', JSON.parse(kv.map.get(`user:${pwUserId}`)).hash === pwUserBefore.hash);
ok('오입력 횟수가 KV에 기록(무차별 대입 방지)', Number(kv.map.get(`rl:pwchange:${pwUserId}`) || 0) >= 1);

res = await context(apiChangePassword, 'POST', '/api/auth/change-password', { token: pwToken, body: PW_BODY('Passw0rd!2345', 'short', 'short') });
ok('새 비밀번호 10자 미만 → 400', res.status === 400, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', { token: pwToken, body: PW_BODY('Passw0rd!2345', 'onlyletterslong', 'onlyletterslong') });
ok('새 비밀번호에 숫자 없음 → 400', res.status === 400, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', { token: pwToken, body: PW_BODY('Passw0rd!2345', '1234567890a', '1234567890b') });
ok('새 비밀번호 확인 불일치 → 400', res.status === 400, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', { token: pwToken, body: PW_BODY('Passw0rd!2345', 'Passw0rd!2345', 'Passw0rd!2345') });
ok('현재와 같은 비밀번호로 변경 → 400', res.status === 400, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', { token: pwToken, body: { newPassword: 'NewPassw0rd!234' } });
ok('현재 비밀번호 없이 요청 → 400', res.status === 400, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', { token: pwToken, body: PW_BODY('Passw0rd!2345', 'NewPassw0rd!234', 'NewPassw0rd!234'), origin: 'https://evil.example' });
ok('다른 사이트에서 온 비밀번호 변경 → 403', res.status === 403, String(res.status));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', { token: pwToken, raw: 'not-json', body: {} });
ok('깨진 JSON 비밀번호 변경 → 400', res.status === 400, String(res.status));

res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
  token: pwToken, body: PW_BODY('Passw0rd!2345', 'NewPassw0rd!234', 'NewPassw0rd!234'),
});
const pwChangedText = await res.clone().text();
payload2 = JSON.parse(pwChangedText);
ok('정상 변경 → 200', res.status === 200 && payload2.ok === true, String(res.status));
ok('변경 응답에 해시·솔트·비밀번호 원문 없음', !/hash|salt|Passw0rd|NewPassw0rd/i.test(pwChangedText));
ok('변경 응답은 로그인 사용자 정보', payload2.user && payload2.user.loginId === 'pwuser1' && payload2.user.role === 'member');
ok('변경 시각을 응답에 표시', typeof payload2.changedAt === 'string' && payload2.changedAt.length >= 20);

const pwUserAfter = JSON.parse(kv.map.get(`user:${pwUserId}`) || 'null');
ok('KV 비밀번호 해시·솔트가 새로 바뀜', pwUserAfter.hash !== pwUserBefore.hash && pwUserAfter.salt !== pwUserBefore.salt);
ok('변경 후에도 솔트+PBKDF2+pepper 해시 방식 유지', pwUserAfter.hash.length === 64 && pwUserAfter.iterations === 25000 && pwUserAfter.pepper === 'hmac-sha256');
ok('KV에 새 비밀번호 원문 없음', !JSON.stringify(pwUserAfter).includes('NewPassw0rd'));
ok('KV 해시가 새 비밀번호와 일치', await verifyPasswordWith(pwUserAfter, 'NewPassw0rd!234', env.AUTH_SECRET));
ok('KV 해시는 구 비밀번호와 불일치', !(await verifyPasswordWith(pwUserAfter, 'Passw0rd!2345', env.AUTH_SECRET)));
ok('변경 뒤 오입력 횟수 초기화', !kv.map.has(`rl:pwchange:${pwUserId}`));

res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'pwuser1', password: 'Passw0rd!2345' } });
ok('변경 후 구 비밀번호 로그인 → 401', res.status === 401, String(res.status));
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'pwuser1', password: 'NewPassw0rd!234' } });
const pwNewToken = tokenOf(res);
ok('변경 후 새 비밀번호 로그인 → 200', res.status === 200 && !!pwNewToken, String(res.status));
res = await context(apiMe, 'GET', '/api/auth/me', { token: pwNewToken, origin: null });
ok('새 세션으로 /api/auth/me 200', res.status === 200 && (await res.json()).user.loginId === 'pwuser1');
res = await context(apiMe, 'GET', '/api/auth/me', { token: pwToken, origin: null });
ok('변경 전에 쓰던 이 브라우저 세션은 유지', res.status === 200, String(res.status));

/* 7-3. 주인 계정(hijun67)도 같은 규칙으로 변경 — 모킹 KV 안에서만 */
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
  token: adminToken, body: PW_BODY('Passw0rd!2345', 'OwnerNew!2345', 'OwnerNew!2345'), origin: null,
});
ok('hijun67 계정 비밀번호 변경 → 200', res.status === 200, String(res.status));
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'hijun67', password: 'Passw0rd!2345' } });
ok('hijun67 구 비밀번호 로그인 → 401', res.status === 401, String(res.status));
res = await context(apiLogin, 'POST', '/api/auth/login', { body: { loginId: 'hijun67', password: 'OwnerNew!2345' } });
const ownerToken = tokenOf(res);
ok('hijun67 새 비밀번호 로그인 → 200', res.status === 200 && !!ownerToken, String(res.status));
res = await context(apiAdminOverview, 'GET', '/api/admin/overview', { token: ownerToken, origin: null });
payload2 = await res.json();
ok('변경한 비밀번호로 /admin 인증까지 통과(관리자 유지)', res.status === 200 && payload2.admin && payload2.admin.loginId === 'hijun67' && payload2.admin.role === 'admin', String(res.status));

/* 7-4. 현재 비밀번호 반복 오입력 제한 */
res = await context(apiRegister, 'POST', '/api/auth/register', { body: { loginId: 'pwrate1', password: 'Passw0rd!2345', name: '제한테스터' } });
const pwRateToken = tokenOf(res);
let lastPwStatus = 0;
for (let i = 0; i < 8; i += 1) {
  res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
    token: pwRateToken, body: PW_BODY(`nope-${i}-nope`, 'NewPassw0rd!234', 'NewPassw0rd!234'),
  });
  lastPwStatus = res.status;
}
ok('현재 비밀번호 8회 오입력 → 400', lastPwStatus === 400, String(lastPwStatus));
res = await context(apiChangePassword, 'POST', '/api/auth/change-password', {
  token: pwRateToken, body: PW_BODY('Passw0rd!2345', 'NewPassw0rd!234', 'NewPassw0rd!234'),
});
payload2 = await res.json();
ok('9번째는 맞는 현재 비밀번호도 429', res.status === 429 && payload2.error === 'too_many_attempts', String(res.status));

/* 7-5. /mybox 비밀번호 변경 화면 산출물 */
const myboxPw = fs.readFileSync(path.join(pub, 'mybox.html'), 'utf8');
const myboxPwJs = fs.readFileSync(path.join(pub, 'mybox.js'), 'utf8');
ok('내 응모함에 비밀번호 변경 폼', myboxPw.includes('id="pw-form"') && myboxPw.includes('id="pw-current"') && myboxPw.includes('id="pw-new"') && myboxPw.includes('id="pw-confirm"'));
ok('비밀번호 변경은 접이식(details) 섹션', /<details[^>]*id="pw-panel"/.test(myboxPw) && myboxPw.includes('비밀번호 변경'));
ok('현재·새·확인 입력은 비밀번호 타입', /id="pw-current"[^>]*type="password"/.test(myboxPw) && /id="pw-new"[^>]*type="password"/.test(myboxPw) && /id="pw-confirm"[^>]*type="password"/.test(myboxPw));
ok('상단 계정 정보(아이디·로그인 방식) 표시', myboxPw.includes('id="account-login"') && myboxPw.includes('id="account-provider"'));
ok('소셜 계정 안내 문구 자리', myboxPw.includes('id="pw-social-note"') && myboxPw.includes('id="pw-social-provider"'));
ok('화면이 /api/auth/change-password 로 저장 요청', myboxPwJs.includes('/api/auth/change-password') && myboxPwJs.includes('confirmPassword'));
ok('소셜 계정은 비밀번호 폼을 숨김(클라이언트)', myboxPwJs.includes('pw-social-note') && /#pw-panel'\)\.hidden = !isLocal/.test(myboxPwJs));
ok('비밀번호 변경 뒤 안내 문구', myboxPwJs.includes('다음 로그인부터 새 비밀번호'));
ok('내 응모함 상단 헤더 [로그인][회원가입] 그대로', inTopbar(myboxPw).includes('data-auth-guest') && inTopbar(myboxPw).includes('>로그인<') && inTopbar(myboxPw).includes('>회원가입<'));
ok('내 응모함 푸터 관리자 아이콘 그대로', myboxPw.includes('class="admin-link"') && myboxPw.includes('href="/admin"'));
ok('비밀번호 변경 CSS(계정 패널·접이식 폼)', fs.readFileSync(path.join(pub, 'style.css'), 'utf8').includes('.account-panel') && fs.readFileSync(path.join(pub, 'style.css'), 'utf8').includes('.pw-panel'));

/* 8. 뉴스레터 구독함·관리자 구독자 목록 */
console.log('\n[8] 뉴스레터 구독함·관리자 목록');

const NL_ORIGIN = 'https://event.cones.info';
async function nlCall(handler, method, path, { body, text, contentType, token, ip = '203.0.113.10', origin = NL_ORIGIN, envOverride } = {}) {
  const headers = new Headers();
  if (body !== undefined) headers.set('content-type', 'application/json');
  if (contentType) headers.set('content-type', contentType);
  if (token) headers.set('cookie', `ep_session=${token}`);
  if (origin) headers.set('origin', origin);
  if (ip) headers.set('cf-connecting-ip', ip);
  const payload = body !== undefined ? JSON.stringify(body) : text;
  return handler({ request: new Request(`${NL_ORIGIN}${path}`, { method, headers, body: payload }), env: envOverride || env, params: {} });
}
const nlKeys = () => [...kv.map.keys()].filter((k) => k.startsWith('nl:sub:'));
const nlKvText = () => [...kv.map.values()].join('\n');
const nlStart = nlKeys().length;

let nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: 'not-an-email', agree: true } });
let nlBody = await nlRes.json();
ok('잘못된 이메일 구독 → 400', nlRes.status === 400 && nlBody.error === 'invalid_email', String(nlRes.status));
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: '' } });
ok('이메일 없는 구독 → 400', nlRes.status === 400, String(nlRes.status));
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: 'no-consent@example.com' } });
nlBody = await nlRes.json();
ok('수신 동의 없으면 400(consent_required)', nlRes.status === 400 && nlBody.error === 'consent_required', String(nlRes.status));
ok('동의 없는 요청은 저장되지 않음', nlKeys().length === nlStart);
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: 'bot@example.com', agree: true, website: 'http://spam.example' } });
ok('허니팟 구독은 조용히 200', nlRes.status === 200 && (await nlRes.json()).accepted === true, String(nlRes.status));
ok('허니팟 주소는 저장되지 않음', !nlKvText().includes('bot@example.com'));

nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: '  Sub.Tester@Example.COM ', agree: true, source: 'index' } });
nlBody = await nlRes.json();
const subToken = new URL(nlBody.unsubscribeUrl || 'https://x/?token=').searchParams.get('token') || '';
ok('정상 구독 → 201', nlRes.status === 201 && nlBody.subscribed === true, String(nlRes.status));
ok('이메일 정규화(공백 제거·소문자)', nlBody.email === 'sub.tester@example.com', nlBody.email);
const subKey = `nl:sub:${nlBody.id}`;
const subRecord = JSON.parse(kv.map.get(subKey) || 'null');
ok('KV에 status=active·구독일시·동의 기록', !!subRecord && subRecord.status === 'active' && !!subRecord.subscribedAt && !!subRecord.consentAt && subRecord.email === 'sub.tester@example.com');
ok('해지 토큰은 원문이 아닌 해시로만 저장', !!subRecord && !!subRecord.tokenHash && [...kv.map.keys()].some((k) => k.startsWith('nl:token:')) && !kv.map.has(`nl:token:${subToken}`));
ok('KV 값에 해지 토큰 원문 없음', subToken.length >= 20 && !nlKvText().includes(subToken));
ok('이메일 색인 키에 주소 원문 없음', ![...kv.map.keys()].some((k) => k.startsWith('nl:email:') && k.includes('sub.tester')));
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: 'sub.tester@example.com', agree: true } });
nlBody = await nlRes.json();
ok('같은 이메일 중복 구독 → 200 + 친절한 안내', nlRes.status === 200 && nlBody.alreadySubscribed === true && /이미 구독/.test(nlBody.message || ''), JSON.stringify(nlBody));
ok('중복 구독은 구독자를 늘리지 않음', nlKeys().length === nlStart + 1, `${nlKeys().length}/${nlStart + 1}`);
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: 'csrf@example.com', agree: true }, origin: 'https://evil.example' });
ok('다른 출처 구독 요청 → 403', nlRes.status === 403, String(nlRes.status));
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { text: 'email=x', contentType: 'text/plain' });
ok('JSON 아닌 본문 → 415', nlRes.status === 415, String(nlRes.status));
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { text: '{not json', contentType: 'application/json' });
ok('깨진 JSON 구독 요청 → 400', nlRes.status === 400, String(nlRes.status));

/* 8-2. 같은 IP 요청 제한 */
let nlLast = 0;
for (let i = 0; i < 8; i += 1) {
  nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: `rl-nl-${i}@example.com`, agree: true }, ip: '198.51.100.77' });
  nlLast = nlRes.status;
}
ok('같은 IP 8회 구독 → 모두 201', nlLast === 201, String(nlLast));
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: 'rl-nl-9@example.com', agree: true }, ip: '198.51.100.77' });
nlBody = await nlRes.json();
ok('IP당 9번째 구독 → 429', nlRes.status === 429 && nlBody.error === 'too_many_requests', String(nlRes.status));

/* 8-3. 해지 링크 */
nlRes = await nlCall(apiNlUnsubscribe, 'GET', `/api/newsletter/unsubscribe?token=${encodeURIComponent(subToken)}&format=json`, { origin: null });
nlBody = await nlRes.json();
ok('해지 링크 상태 확인(JSON) → active', nlRes.status === 200 && nlBody.state === 'active', JSON.stringify(nlBody));
ok('해지 확인 응답은 이메일을 가림', /^su\*+@example\.com$/.test(nlBody.email || '') && !JSON.stringify(nlBody).includes('sub.tester@example.com'), nlBody.email);
nlRes = await nlCall(apiNlUnsubscribe, 'GET', `/api/newsletter/unsubscribe?token=${encodeURIComponent(subToken)}`, { origin: null });
const unsubHtml = await nlRes.text();
ok('해지 확인 화면 → 200 HTML', nlRes.status === 200 && (nlRes.headers.get('content-type') || '').includes('text/html'), nlRes.headers.get('content-type') || '');
ok('확인 화면에 POST 폼·토큰·noindex', unsubHtml.includes('method="post"') && unsubHtml.includes('/api/newsletter/unsubscribe') && unsubHtml.includes('name="token"') && /noindex/.test(nlRes.headers.get('x-robots-tag') || ''));
ok('확인 화면에도 이메일 원문 없음', !unsubHtml.includes('sub.tester@example.com'));
nlRes = await nlCall(apiNlUnsubscribe, 'GET', '/api/newsletter/unsubscribe', { origin: null });
ok('토큰 없는 해지 화면 → 404 안내', nlRes.status === 404, String(nlRes.status));
nlRes = await nlCall(apiNlUnsubscribe, 'GET', '/api/newsletter/unsubscribe?token=abcdefghijklmnopqrstuvwxyz', { origin: null });
ok('잘못된 해지 토큰 → 404', nlRes.status === 404, String(nlRes.status));
nlRes = await nlCall(apiNlUnsubscribe, 'POST', '/api/newsletter/unsubscribe', { body: { token: subToken }, origin: 'https://evil.example' });
ok('다른 출처 해지 요청 → 403', nlRes.status === 403, String(nlRes.status));
nlRes = await nlCall(apiNlUnsubscribe, 'POST', '/api/newsletter/unsubscribe', { body: { token: 'abcdefghijklmnopqrstuvwxyz' }, origin: 'null' });
ok('Origin: null 이어도 잘못된 토큰은 404', nlRes.status === 404, String(nlRes.status));
nlRes = await nlCall(apiNlUnsubscribe, 'POST', '/api/newsletter/unsubscribe', { text: `token=${encodeURIComponent(subToken)}`, contentType: 'application/x-www-form-urlencoded' });
const unsubDoneHtml = await nlRes.text();
ok('해지 실행(POST 폼) → 200 완료 화면', nlRes.status === 200 && unsubDoneHtml.includes('구독을 해지했습니다'), String(nlRes.status));
const afterUnsub = JSON.parse(kv.map.get(subKey) || 'null');
ok('KV 상태 → unsubscribed + 해지 시각', !!afterUnsub && afterUnsub.status === 'unsubscribed' && !!afterUnsub.unsubscribedAt);
nlRes = await nlCall(apiNlUnsubscribe, 'GET', `/api/newsletter/unsubscribe?token=${encodeURIComponent(subToken)}&format=json`, { origin: null });
nlBody = await nlRes.json();
ok('해지 후 링크 상태 → unsubscribed', nlRes.status === 200 && nlBody.state === 'unsubscribed');
nlRes = await nlCall(apiNlUnsubscribe, 'POST', '/api/newsletter/unsubscribe', { body: { token: subToken } });
nlBody = await nlRes.json();
ok('같은 링크로 다시 해지 → alreadyUnsubscribed', nlRes.status === 200 && nlBody.alreadyUnsubscribed === true, JSON.stringify(nlBody));

/* 8-4. 재구독이면 새 토큰·예전 링크 무효 */
nlRes = await nlCall(apiNlSubscribe, 'POST', '/api/newsletter/subscribe', { body: { email: 'sub.tester@example.com', agree: true } });
nlBody = await nlRes.json();
ok('해지한 주소 재구독 → 201 resubscribed', nlRes.status === 201 && nlBody.resubscribed === true, JSON.stringify(nlBody));
const newSubToken = new URL(nlBody.unsubscribeUrl || 'https://x/?token=').searchParams.get('token') || '';
ok('재구독 시 새 해지 토큰 발급', !!newSubToken && newSubToken !== subToken);
nlRes = await nlCall(apiNlUnsubscribe, 'GET', `/api/newsletter/unsubscribe?token=${encodeURIComponent(subToken)}&format=json`, { origin: null });
ok('예전 해지 링크는 재구독 뒤 404', nlRes.status === 404, String(nlRes.status));
nlRes = await nlCall(apiNlUnsubscribe, 'POST', '/api/newsletter/unsubscribe', { body: { token: newSubToken }, origin: 'null' });
nlBody = await nlRes.json();
ok('브라우저 폼(Origin: null)으로 해지해도 200', nlRes.status === 200 && nlBody.unsubscribed === true, String(nlRes.status));

/* 8-5. 관리자 구독자 목록·CSV·삭제 */
nlRes = await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers', { origin: null, token: '' });
ok('미로그인 구독자 목록 → 401', nlRes.status === 401, String(nlRes.status));
nlBody = await nlRes.json();
ok('401 응답에 구독자 없음', !('items' in nlBody) && !('count' in nlBody));
nlRes = await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers', { origin: null, token: tokenA });
ok('일반 회원 구독자 목록 → 403', nlRes.status === 403, String(nlRes.status));
nlRes = await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers', { origin: null, token: adminToken });
const nlList = await nlRes.json();
ok('관리자 구독자 목록 → 200', nlRes.status === 200 && Array.isArray(nlList.items), String(nlRes.status));
ok('목록에 이메일·상태', nlList.items.some((i) => i.email === 'sub.tester@example.com' && ['active', 'unsubscribed'].includes(i.status)) && nlList.items.some((i) => i.email === 'rl-nl-0@example.com' && i.status === 'active'));
ok('목록 응답에 토큰·IP 해시 없음', !/tokenHash|ipHash/.test(JSON.stringify(nlList)));
ok('전체/구독중/해지 수 일치', nlList.counts.total === nlList.items.length && nlList.counts.active + nlList.counts.unsubscribed === nlList.counts.total, JSON.stringify(nlList.counts));

nlRes = await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers?format=csv', { origin: null });
ok('미로그인 CSV → 401', nlRes.status === 401, String(nlRes.status));
nlRes = await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers?format=csv', { origin: null, token: tokenA });
ok('일반 회원 CSV → 403', nlRes.status === 403, String(nlRes.status));
nlRes = await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers?format=csv', { origin: null, token: adminToken });
const nlCsvBytes = new Uint8Array(await nlRes.clone().arrayBuffer());
const nlCsv = await nlRes.text();
ok('관리자 CSV → 200 text/csv', nlRes.status === 200 && (nlRes.headers.get('content-type') || '').includes('text/csv'), nlRes.headers.get('content-type') || '');
ok('CSV 머리글·구독 이메일·첨부 파일명', nlCsv.includes('이메일') && nlCsv.includes('sub.tester@example.com') && /attachment; filename="event-pick-newsletter-/.test(nlRes.headers.get('content-disposition') || ''));
ok('CSV는 엑셀용 BOM으로 시작', nlCsvBytes[0] === 0xEF && nlCsvBytes[1] === 0xBB && nlCsvBytes[2] === 0xBF, [...nlCsvBytes.slice(0, 3)].join(','));

const nlTarget = nlList.items.find((i) => i.email === 'sub.tester@example.com');
const nlTargetRecord = JSON.parse(kv.map.get(`nl:sub:${nlTarget.id}`) || 'null');
nlRes = await nlCall(apiAdminNlDelete, 'DELETE', `/api/admin/newsletter/subscribers?id=${encodeURIComponent(nlTarget.id)}`, { origin: null });
ok('미로그인 구독자 삭제 → 401', nlRes.status === 401, String(nlRes.status));
nlRes = await nlCall(apiAdminNlDelete, 'DELETE', `/api/admin/newsletter/subscribers?id=${encodeURIComponent(nlTarget.id)}`, { origin: null, token: tokenA });
ok('일반 회원 구독자 삭제 → 403', nlRes.status === 403, String(nlRes.status));
nlRes = await nlCall(apiAdminNlDelete, 'DELETE', '/api/admin/newsletter/subscribers?id=nl_missing', { token: adminToken });
ok('없는 구독자 삭제 → 404', nlRes.status === 404, String(nlRes.status));
nlRes = await nlCall(apiAdminNlDelete, 'DELETE', `/api/admin/newsletter/subscribers?id=${encodeURIComponent(nlTarget.id)}`, { token: adminToken });
ok('관리자 구독자 삭제 → 200', nlRes.status === 200, String(nlRes.status));
ok('삭제 시 KV 레코드·해지 토큰·이메일 색인 제거', !kv.map.has(`nl:sub:${nlTarget.id}`) && !kv.map.has(`nl:token:${nlTargetRecord.tokenHash}`) && ![...kv.map.entries()].some(([k, v]) => k.startsWith('nl:email:') && v === nlTarget.id));
nlRes = await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers', { origin: null, token: adminToken });
nlBody = await nlRes.json();
ok('삭제한 구독자는 목록에서 사라짐', !nlBody.items.some((i) => i.id === nlTarget.id));

nlRes = await nlCall(apiAdminOverview, 'GET', '/api/admin/overview', { origin: null, token: adminToken });
nlBody = await nlRes.json();
ok('관리자 개요에 구독자 수', nlRes.status === 200 && !!nlBody.newsletter && nlBody.newsletter.active >= 8 && nlBody.newsletter.active + nlBody.newsletter.unsubscribed === nlBody.newsletter.total, JSON.stringify(nlBody.newsletter || {}));

/* 8-6. 정적 산출물·공개 노출 */
const nlIndex = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const nlDetail = fs.readFileSync(path.join(pub, 'e', `${rebuilt.events[0].id}.html`), 'utf8');
ok('목록에 뉴스레터 구독 폼', nlIndex.includes('id="newsletter-form"') && nlIndex.includes('id="newsletter-email"'));
ok('목록 구독 폼에 수신 동의·개인정보 링크', /id="newsletter-agree"[^>]*required/.test(nlIndex) && nlIndex.includes('이벤트 소식 이메일 수신에 동의합니다') && nlIndex.includes('href="/privacy"'));
ok('구독 폼은 목록 아래·푸터 위', nlIndex.indexOf('id="newsletter-form"') > nlIndex.indexOf('id="list"') && nlIndex.indexOf('id="newsletter-form"') < nlIndex.indexOf('<footer'));
ok('상세 페이지에도 같은 구독 폼', nlDetail.includes('id="newsletter-form"') && nlDetail.includes('data-source="detail"'));
ok('상세 페이지 구독 폼은 광고·푸터 위', nlDetail.indexOf('id="newsletter-form"') < nlDetail.indexOf('data-ad="detail"') && nlDetail.indexOf('id="newsletter-form"') < nlDetail.indexOf('<footer'));
ok('목록·상세에 구독 스크립트 로드', nlIndex.includes('/newsletter.js') && nlDetail.includes('/newsletter.js'));
ok('구독 스크립트가 API로 전송', fs.readFileSync(path.join(pub, 'newsletter.js'), 'utf8').includes('/api/newsletter/subscribe'));
ok('관리자 화면에 뉴스레터 탭·표·CSV', adminHtmlOut.includes('data-panel="newsletter"') && adminHtmlOut.includes('id="admin-nl-table"') && adminHtmlOut.includes('/api/admin/newsletter/subscribers?format=csv'));
ok('관리자 스크립트가 목록·삭제 API 사용', fs.readFileSync(path.join(pub, 'admin.js'), 'utf8').includes('/api/admin/newsletter/subscribers'));
ok('공개 HTML·JS에 구독자 이메일 없음', !/sub\.tester@example\.com|rl-nl-\d+@example\.com/.test(nlIndex + nlDetail + fs.readFileSync(path.join(pub, 'admin.js'), 'utf8') + fs.readFileSync(path.join(pub, 'newsletter.js'), 'utf8')));
ok('개인정보처리방침에 뉴스레터 구독 항목', privacyHtml.includes('뉴스레터 구독') && privacyHtml.includes('수신 동의'));


/* 9. 🛠️ 상단 관리자 바로가기 & 📮 뉴스레터 발송 */
console.log('\n[9] 관리자 바로가기 버튼 · 뉴스레터 발송');

/* 9-1. 상단 헤더 관리자 바로가기 (관리자 역할에만 노출) */
const hdrIndex = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const hdrMybox = fs.readFileSync(path.join(pub, 'mybox.html'), 'utf8');
const hdrJs = fs.readFileSync(path.join(pub, 'auth-header.js'), 'utf8');
const adminBtnRe = /<a class="auth-btn auth-admin" href="\/admin" data-auth-admin hidden[^>]*>/;
ok('목록 헤더에 🛠️ 관리자 바로가기(기본 숨김)', adminBtnRe.test(hdrIndex) && hdrIndex.includes('🛠️'));
ok('내 응모함 헤더에 🛠️ 관리자 바로가기(기본 숨김)', adminBtnRe.test(hdrMybox));
ok('관리자 버튼은 top-auth 안에 있음', hdrIndex.indexOf('id="top-auth"') < hdrIndex.indexOf('data-auth-admin') && hdrIndex.indexOf('data-auth-admin') < hdrIndex.indexOf('</header>'));
ok('헤더 스크립트가 role=admin 일 때만 보여 줌', hdrJs.includes('data-auth-admin') && /role === 'admin'/.test(hdrJs) && /adminItems\.forEach\(function \(el\) \{ el\.hidden = !admin; \}\)/.test(hdrJs));
ok('일반 회원·비로그인은 관리자 버튼 숨김(마크업 hidden + data-admin=false)', hdrJs.includes("box.setAttribute('data-admin', admin ? 'true' : 'false')") && /data-auth-admin hidden/.test(hdrIndex));
ok('관리자 버튼 모바일 축약 CSS(아이콘만)', /@media \(max-width: 760px\)[\s\S]*\.auth-admin-text \{ display: none; \}/.test(fs.readFileSync(path.join(pub, 'style.css'), 'utf8')));

/* 9-2. 뉴스레터 본문 자동 작성(newsletterDraft) */
const draftEvents = [
  { id: 'd1', title: '서울 스케이트장 <개장>', organizer: '서울시', category: '정부·지자체', type: '경품·이벤트', end: '2026-12-14', prize: '커피 100명', howTo: '댓글 남기기', url: 'https://event.cones.info/e/d1' },
  { id: 'd2', title: '국민 퀴즈 이벤트', organizer: 'KB국민카드', category: '기업', type: '퀴즈', end: '2026-12-20', prize: '1만원 상품권', howTo: '퀴즈 참여', url: 'https://event.cones.info/e/d2' },
  { id: 'd3', title: '이미 끝난 이벤트', organizer: '테스트', category: '기업', type: '경품·이벤트', end: '2026-12-01', prize: 'x', howTo: '구매 후 응모', url: 'https://event.cones.info/e/d3' },
];
const draftNow = new Date('2026-12-11T10:00:00+09:00');
const draft = newsletterDraft(draftEvents, { now: draftNow, site: 'https://event.cones.info' });
ok('자동 채우기: 제목에 마감 건수', draft.subject.includes('마감 1건'), draft.subject);
ok('자동 채우기: 마감 지난 이벤트 제외', !draft.html.includes('이미 끝난 이벤트') && !draft.text.includes('이미 끝난 이벤트'));
ok('자동 채우기: HTML에 D-day·공식 링크·경품', draft.html.includes('D-3') && draft.html.includes('https://event.cones.info/e/d1') && draft.html.includes('커피 100명'));
ok('자동 채우기: HTML 값을 그대로 넣지 않고 이스케이프', draft.html.includes('&lt;개장&gt;') && !draft.html.includes('<개장>'));
ok('자동 채우기: 텍스트 본문·건수 요약', draft.text.includes('전체 목록: https://event.cones.info') && draft.counts.soon === 1 && draft.counts.active === 2, JSON.stringify(draft.counts));
ok('자동 채우기: 해지 링크는 본문에 넣지 않음(발송 때 사람별로 붙임)', !/unsubscribe|해지 링크/.test(draft.html));
const emptyDraft = newsletterDraft([], { now: draftNow });
ok('이벤트가 없어도 제목·본문 틀 유지', Boolean(emptyDraft.subject) && emptyDraft.html.includes('이벤트픽') && emptyDraft.counts.active === 0);

/* 9-3. 발송 수단 상태 */
const noneStatus = newsletterStatusOf({});
ok('키가 없으면 ready=false·provider=none(정직한 상태)', noneStatus.ready === false && noneStatus.provider === 'none' && noneStatus.setup.some((s) => s.name === 'RESEND_API_KEY') && !JSON.stringify(noneStatus).includes('re_'));
const resendStatus = newsletterStatusOf({ RESEND_API_KEY: 're_secret_key_value' });
ok('RESEND_API_KEY 있으면 ready·resend, 키 값은 응답에 없음', resendStatus.ready && resendStatus.provider === 'resend' && !JSON.stringify(resendStatus).includes('re_secret_key_value') && resendStatus.from.includes('admin@cones.info'), JSON.stringify(resendStatus.from));
const hookStatus = newsletterStatusOf({ NEWSLETTER_WEBHOOK_URL: 'https://script.google.com/macros/s/abc/exec' });
ok('웹훅 주소만 있어도 ready·webhook', hookStatus.ready && hookStatus.provider === 'webhook' && hookStatus.webhookConfigured);
ok('http 웹훅 주소는 거부(https 만)', newsletterStatusOf({ NEWSLETTER_WEBHOOK_URL: 'http://insecure.example/hook' }).ready === false);

/* 9-4. 관리자 발송 API — 권한·유효성 (키가 없을 때) */
let sRes = await nlCall(apiAdminNlStatus, 'GET', '/api/admin/newsletter/status', { origin: null });
ok('상태 API 미로그인 → 401', sRes.status === 401, String(sRes.status));
sRes = await nlCall(apiAdminNlStatus, 'GET', '/api/admin/newsletter/status', { origin: null, token: tokenA });
ok('상태 API 일반 회원 → 403', sRes.status === 403, String(sRes.status));
sRes = await nlCall(apiAdminNlStatus, 'GET', '/api/admin/newsletter/status', { origin: null, token: adminToken });
let sBody = await sRes.json();
ok('상태 API 관리자 → 200, 구독자 수·준비 상태', sRes.status === 200 && sBody.provider && sBody.subscribers && sBody.provider.ready === false, JSON.stringify(sBody.provider || {}));
ok('상태 API 응답에 비밀 키 없음', !JSON.stringify(sBody).includes('re_') && !JSON.stringify(sBody).includes('secret'));

const logCount = () => [...kv.map.keys()].filter((k) => k.startsWith('nl:log:')).length;
const logRows = () => [...kv.map.entries()].filter(([k]) => k.startsWith('nl:log:')).map(([, v]) => JSON.parse(v));
const SEND_BODY = { mode: 'test', subject: '테스트 제목', html: '<p>본문입니다</p>', text: '본문입니다', to: 'owner@example.com' };

let sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { origin: null, body: SEND_BODY });
ok('발송 API 미로그인 → 401', sendRes.status === 401, String(sendRes.status));
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { origin: null, token: tokenA, body: SEND_BODY });
ok('발송 API 일반 회원 → 403', sendRes.status === 403, String(sendRes.status));
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, origin: 'https://evil.example', body: SEND_BODY });
ok('다른 사이트에서 온 발송 요청 → 403', sendRes.status === 403, String(sendRes.status));
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: { ...SEND_BODY, mode: 'all' } });
ok('mode 값이 틀리면 400', sendRes.status === 400 && (await sendRes.json()).error === 'invalid_mode');
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: { ...SEND_BODY, subject: '   ' } });
ok('제목 없으면 400', sendRes.status === 400 && (await sendRes.json()).error === 'missing_subject');
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: { ...SEND_BODY, html: '', text: '' } });
ok('본문 없으면 400', sendRes.status === 400 && (await sendRes.json()).error === 'empty_body');
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: { ...SEND_BODY, subject: 'x'.repeat(151) } });
ok('제목 151자 → 400', sendRes.status === 400 && (await sendRes.json()).error === 'subject_too_long');
const logsBeforeNoKey = logCount();
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: SEND_BODY });
let noKeyBody = await sendRes.json();
ok('발송 키가 없으면 409 not_configured (가짜 성공 없음)', sendRes.status === 409 && noKeyBody.error === 'not_configured' && noKeyBody.ok === false, String(sendRes.status));
ok('409 응답에 붙일 환경변수 안내·준비 상태', Array.isArray(noKeyBody.provider && noKeyBody.provider.setup) && noKeyBody.provider.ready === false && /RESEND_API_KEY/.test(noKeyBody.message));
ok('키 없이 보낸 요청은 이력에 남지 않음', logCount() === logsBeforeNoKey);

/* 9-5. 실제 발송 — Resend 응답을 모의 fetch 로 대신 */
const originalFetch = globalThis.fetch;
const sentCalls = [];
let resendFail = false;
globalThis.fetch = async (url, init = {}) => {
  const target = String(url);
  if (target.startsWith('https://api.resend.com/')) {
    const payload = JSON.parse(init.body || 'null');
    sentCalls.push({ url: target, payload, auth: (init.headers || {}).authorization });
    if (resendFail) {
      return new Response(JSON.stringify({ message: 'domain is not verified', statusCode: 403 }), { status: 403, headers: { 'content-type': 'application/json' } });
    }
    const ids = Array.isArray(payload) ? payload.map((_, i) => ({ id: `re_${sentCalls.length}_${i}` })) : { id: `re_${sentCalls.length}` };
    return new Response(JSON.stringify(Array.isArray(payload) ? { data: ids } : ids), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (target.startsWith('https://script.google.com/')) {
    const payload = JSON.parse(init.body || 'null');
    sentCalls.push({ url: target, payload, auth: '' });
    return new Response(JSON.stringify({ ok: true, sent: (payload.messages || []).length }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return originalFetch(url, init);
};
const resendEnv = { ...env, RESEND_API_KEY: 're_test_key_0001', NEWSLETTER_FROM: '이벤트픽 <admin@cones.info>' };

const nlAdminUserId = kv.map.get('login:hijun67');
const adminUserEmail = JSON.parse(kv.map.get(`user:${nlAdminUserId}`) || '{}').email || '';
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: SEND_BODY, envOverride: resendEnv });
let testBody = await sendRes.json();
const singleCall = sentCalls[sentCalls.length - 1];
ok('테스트 발송 → 200·1명', sendRes.status === 200 && testBody.sent === 1 && testBody.mode === 'test', String(sendRes.status));
ok('Resend 단건 엔드포인트로 호출', singleCall.url === 'https://api.resend.com/emails' && !Array.isArray(singleCall.payload));
ok('보내는 사람 기본값 admin@cones.info', singleCall.payload.from === '이벤트픽 <admin@cones.info>' && singleCall.auth === 'Bearer re_test_key_0001', singleCall.payload.from);
ok('테스트 제목에 [테스트] 표시·본문에 테스트 안내', singleCall.payload.subject.startsWith('[테스트]') && singleCall.payload.html.includes('실제 구독자에게는 아직 보내지 않았습니다'));
ok('테스트 받는 사람 = 요청한 주소', Array.isArray(singleCall.payload.to) && singleCall.payload.to[0] === 'owner@example.com', `${JSON.stringify(singleCall.payload.to)} / admin email=${adminUserEmail}`);
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, envOverride: resendEnv, body: { ...SEND_BODY, to: '' } });
ok('관리자 계정에 이메일이 없고 테스트 주소도 비면 400(가짜 성공 없음)', sendRes.status === 400 && !adminUserEmail ? (await sendRes.json()).error === 'invalid_test_email' : sendRes.status !== 200, String(sendRes.status));
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, envOverride: resendEnv, body: { ...SEND_BODY, to: 'not-an-email' } });
ok('테스트 주소 형식 오류 → 400', sendRes.status === 400 && (await sendRes.json()).error === 'invalid_test_email');
const testLog = logRows().find((r) => r.id === testBody.log.id);
ok('테스트 발송 이력 KV 저장(제목·성공 수·실행자)', Boolean(testLog) && testLog.mode === 'test' && testLog.sent === 1 && testLog.subject === '테스트 제목' && String(testLog.by).includes('hijun67'));
ok('이력에 받는 사람은 가린 주소만 저장', testLog.recipients.every((r) => r.includes('*')), JSON.stringify(testLog.recipients));
ok('이력에 메일 본문 전체는 저장하지 않음', !JSON.stringify(testLog).includes('본문입니다</p>'));

/* 9-6. 전체 구독자 발송 — 해지자 제외·사람별 해지 링크 */
const activeBefore = (await (await nlCall(apiAdminNl, 'GET', '/api/admin/newsletter/subscribers', { origin: null, token: adminToken })).json());
const activeItems = activeBefore.items.filter((r) => r.status !== 'unsubscribed');
sentCalls.length = 0;
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', {
  token: adminToken, envOverride: resendEnv,
  body: { mode: 'broadcast', subject: '12월 셋째 주 마감 이벤트', html: '<p>이번 주 마감 이벤트입니다.</p>', text: '이번 주 마감 이벤트입니다.' },
});
let bcastBody = await sendRes.json();
const batchCall = sentCalls[sentCalls.length - 1];
ok('전체 발송 → 200·구독중 인원에게', sendRes.status === 200 && bcastBody.sent === activeItems.length && bcastBody.total >= activeItems.length, `${sendRes.status} sent=${bcastBody.sent} active=${activeItems.length}`);
ok('배치 엔드포인트 + 100통 이하 배열', batchCall.url === 'https://api.resend.com/emails/batch' && Array.isArray(batchCall.payload) && batchCall.payload.length === activeItems.length);
ok('해지한 주소에는 보내지 않음', !batchCall.payload.some((m) => activeBefore.items.some((r) => r.status === 'unsubscribed' && r.email === m.to[0])));
ok('사람마다 다른 구독 해지 링크(List-Unsubscribe)', new Set(batchCall.payload.map((m) => (m.headers || {})['List-Unsubscribe'])).size === batchCall.payload.length && batchCall.payload.every((m) => /^<https:\/\/event\.cones\.info\/api\/newsletter\/unsubscribe\?token=/.test((m.headers || {})['List-Unsubscribe'] || '')));
ok('본문 푸터에 구독 해지 안내', batchCall.payload.every((m) => m.html.includes('구독 해지') && m.html.includes('/api/newsletter/unsubscribe?token=')));
const firstTok = decodeURIComponent(String((batchCall.payload[0].headers || {})['List-Unsubscribe']).replace(/^</, '').replace(/>$/, '').split('token=')[1] || '');
const firstTarget = activeItems.find((r) => r.email === batchCall.payload[0].to[0]);
ok('발송한 해지 토큰이 그 구독자의 토큰과 같음', firstTok === await unsubscribeTokenFor(firstTarget.id, env.AUTH_SECRET) && firstTok.startsWith(`${firstTarget.id}.`));
nlRes = await nlCall(apiNlUnsubscribe, 'GET', `/api/newsletter/unsubscribe?token=${encodeURIComponent(firstTok)}&format=json`, { origin: null });
const tokBody = await nlRes.json();
ok('메일 속 해지 링크가 실제로 열림(active)', nlRes.status === 200 && tokBody.state === 'active' && tokBody.email.includes('*'), JSON.stringify(tokBody));
const bcastLog = logRows().find((r) => r.id === bcastBody.log.id);
ok('전체 발송 이력 저장(모드·성공 수·남은 수)', bcastLog.mode === 'broadcast' && bcastLog.sent === activeItems.length && bcastLog.remaining === 0 && bcastLog.provider === 'resend');

/* 9-7. 발송 서비스 실패 — 502 + 실패 기록 */
resendFail = true;
const failBefore = logCount();
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: SEND_BODY, envOverride: resendEnv });
let failBody = await sendRes.json();
ok('발송 서비스 오류 → 502 send_failed', sendRes.status === 502 && failBody.error === 'send_failed', String(sendRes.status));
ok('실패 응답에 원인·이력', /domain is not verified/.test(JSON.stringify(failBody)) && failBody.log && failBody.log.sent === 0);
ok('실패도 이력에 남음', logCount() === failBefore + 1 && logRows().some((r) => r.sent === 0 && (r.errors || []).length));
resendFail = false;

/* 9-8. 웹훅(Google Apps Script 등) 발송 */
sentCalls.length = 0;
const hookEnv = { ...env, NEWSLETTER_WEBHOOK_URL: 'https://script.google.com/macros/s/abc/exec', NEWSLETTER_WEBHOOK_TOKEN: 'hook-token-123' };
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, body: SEND_BODY, envOverride: hookEnv });
const hookCall = sentCalls[sentCalls.length - 1];
ok('웹훅 모드 테스트 발송 → 200', sendRes.status === 200 && (await sendRes.json()).sent === 1, String(sendRes.status));
ok('웹훅으로 한 번에 묶어 POST(to·subject·html·token)', hookCall.url === 'https://script.google.com/macros/s/abc/exec' && hookCall.payload.kind === 'test' && hookCall.payload.token === 'hook-token-123' && Array.isArray(hookCall.payload.messages) && hookCall.payload.messages[0].to);
sentCalls.length = 0;
sendRes = await nlCall(apiAdminNlSend, 'POST', '/api/admin/newsletter/send', { token: adminToken, envOverride: hookEnv, body: { ...SEND_BODY, mode: 'broadcast', subject: '웹훅 발송' } });
const hookBcast = sentCalls[sentCalls.length - 1];
ok('웹훅 전체 발송 — 메시지마다 해지 주소', sendRes.status === 200 && hookBcast.payload.messages.length === activeItems.length && hookBcast.payload.messages.every((m) => /token=/.test(m.unsubscribeUrl)));

/* 9-9. 발송 이력 API·화면 */
sRes = await nlCall(apiAdminNlLogs, 'GET', '/api/admin/newsletter/logs', { origin: null });
ok('발송 이력 API 미로그인 → 401', sRes.status === 401);
sRes = await nlCall(apiAdminNlLogs, 'GET', '/api/admin/newsletter/logs', { origin: null, token: adminToken });
sBody = await sRes.json();
ok('발송 이력 API 관리자 → 최근순 목록', sRes.status === 200 && sBody.items.length >= 3 && sBody.items[0].at >= sBody.items[sBody.items.length - 1].at);
ok('이력 응답에 본문·원본 주소 없음', !JSON.stringify(sBody).includes('<p>') && !JSON.stringify(sBody).match(/[A-Za-z0-9._%+-]+@example\.com/));
globalThis.fetch = originalFetch;

/* 9-10. 관리자 화면 산출물 */
const nlPanel = adminHtmlOut.slice(adminHtmlOut.indexOf('data-panel="newsletter" hidden'), adminHtmlOut.indexOf('data-panel="contacts" hidden'));
ok('뉴스레터 탭에 상태 배지·안내', nlPanel.includes('id="admin-nl-badge"') && nlPanel.includes('id="admin-nl-send-note"') && nlPanel.includes('id="admin-nl-setup"'));
ok('뉴스레터 탭에 제목·본문 입력', nlPanel.includes('id="admin-nl-subject"') && nlPanel.includes('id="admin-nl-html"') && nlPanel.includes('id="admin-nl-text"'));
ok('뉴스레터 탭에 자동 채우기·미리보기', nlPanel.includes('id="admin-nl-autofill"') && nlPanel.includes('id="admin-nl-preview"') && nlPanel.includes('마감임박 이벤트 자동 채우기'));
ok('뉴스레터 탭에 테스트·전체 발송 버튼', nlPanel.includes('id="admin-nl-test"') && nlPanel.includes('id="admin-nl-broadcast"') && nlPanel.includes('id="admin-nl-test-to"'));
ok('뉴스레터 탭에 초안(mailto)·이메일 복사', nlPanel.includes('id="admin-nl-mailto"') && nlPanel.includes('id="admin-nl-copy-emails"'));
ok('뉴스레터 탭에 발송 이력 표', nlPanel.includes('id="admin-nl-logs"'));
const adminJsOut = fs.readFileSync(path.join(pub, 'admin.js'), 'utf8');
ok('관리자 스크립트가 발송·상태·이력 API 사용', adminJsOut.includes('/api/admin/newsletter/send') && adminJsOut.includes('/api/admin/newsletter/status') && adminJsOut.includes('/api/admin/newsletter/logs'));
ok('관리자 스크립트가 data/events.json 으로 자동 채우기', adminJsOut.includes("fetch('/data/events.json'") && adminJsOut.includes('newsletterDraft'));
const bcastFn = adminJsOut.slice(adminJsOut.indexOf('async function sendNewsletterBroadcast'), adminJsOut.indexOf("$('#admin-nl-autofill').addEventListener"));
ok('관리자 스크립트 — 전체 발송은 확인창 뒤에만', bcastFn.includes('confirm(') && bcastFn.indexOf('confirm(') < bcastFn.indexOf("api('/api/admin/newsletter/send'"));
ok('공개 화면에는 발송 API·관리자 버튼 외 관리자 기능 없음', !fs.readFileSync(path.join(pub, 'app.js'), 'utf8').includes('newsletter/send'));

/* 10. 🏛️ 복지픽 홍보 배너 */
console.log('\n[10] 복지픽 홍보 배너');
const bkIndex = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const bkCss = fs.readFileSync(path.join(pub, 'style.css'), 'utf8');
const bkBanner = bkIndex.slice(bkIndex.indexOf('data-bokji-banner') - 200, bkIndex.indexOf('data-bokji-banner') + 1400);
ok('목록에 복지픽 배너 카드', bkIndex.includes('id="bokji-banner"') && bkIndex.includes('data-bokji-banner') && bkIndex.includes('class="bk-banner"'));
ok('배너는 복지픽(welfare.cones.info)으로 새 창 연결', /<a[^>]*class="bk-banner"[^>]*href="https:\/\/welfare\.cones\.info"[^>]*target="_blank"[^>]*rel="noopener"/.test(bkIndex));
ok('배너 문구 — 정부지원금·복지혜택·592건·바로가기', bkBanner.includes('정부지원금') && bkBanner.includes('복지혜택') && bkBanner.includes('592') && bkBanner.includes('복지픽 바로가기'));
ok('배너는 이벤트 목록 바로 위(필터 아래)', bkIndex.indexOf('data-bokji-banner') > bkIndex.indexOf('class="filters"') && bkIndex.indexOf('data-bokji-banner') < bkIndex.indexOf('id="list"') && bkIndex.indexOf('data-bokji-banner') < bkIndex.indexOf('<footer'));
ok('배너 아이콘·새 창 안내(접근성)', bkBanner.includes('🏛️') && bkBanner.includes('aria-hidden="true"') && bkBanner.includes('sr-only') && bkBanner.includes('새 창에서 열립니다'));
ok('배너 스타일(카드·버튼)', bkCss.includes('.bk-banner') && bkCss.includes('.bk-btn') && bkCss.includes('.bk-eyebrow'));
ok('배너 다크 테마·모바일 대응 CSS', /:root\[data-theme="dark"\] \.bk-banner/.test(bkCss) && /@media \(max-width: 760px\)[\s\S]*\.bk-banner \{[\s\S]*?grid-template-areas: "mark copy" "cta cta"/.test(bkCss));
ok('배너는 스크립트 없이 정적 마크업', !fs.readFileSync(path.join(pub, 'app.js'), 'utf8').includes('bokji'));
ok('배너를 더해도 기존 요소 그대로(파트너스·애드센스·무료 필터·접힌 필터)', bkIndex.includes('id="quick-free"') && bkIndex.includes('id="filter-panel-toggle"') && bkIndex.includes('ca-pub-9904013117542370') && fs.readFileSync(path.join(pub, 'partner.js'), 'utf8').includes('pn=661'));

console.log(`\n결과: ${pass}개 통과, ${fails.length}개 실패`);
if (fails.length) {
  console.log('\n실패 목록:\n' + fails.map((f) => ' - ' + f).join('\n'));
  process.exit(1);
}
