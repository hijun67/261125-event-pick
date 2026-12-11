import {
  filterEvents, sortEvents, hotEvents, summarize, renderCard, renderRow, renderSpot, renderDetail,
  icsFor, todayKST, isFreeEntry,
} from '/lib.mjs?v=3afd4edd86';
import { mountAds } from '/ads.js?v=3afd4edd86';
import { loadPartnerNews, partnerCardHtml, partnerInsertPositions } from '/partner.js?v=3afd4edd86';

const LS = { theme: 'eventpick.theme.v1', view: 'eventpick.view.v1', saved: 'eventpick.saved.v1', done: 'eventpick.done.v1' };
const state = {
  q: '', category: '전체', entry: '전체', channel: '전체', prize: '전체', scale: '전체', difficulty: '전체',
  status: '전체', sort: 'deadline', view: 'card', free: false,
};
let events = [];
let saved = new Set();
let done = new Set();
let partnerNews = [];

const $ = (sel) => document.querySelector(sel);
const cardsEl = $('#cards');
const countEl = $('#result-count');
const emptyEl = $('#empty');
const errEl = $('#load-error');
const clearQ = $('#clear-q');
const dialog = $('#detail');
const detailBody = $('#detail-body');
const spotsEl = $('#spots');
const spotStrip = $('#spot-strip');
const toastEl = $('#toast');
const filterPanelToggle = $('#filter-panel-toggle');
const filterPanel = $('#filter-panel');
const filterPanelLabel = $('#filter-panel-label');
const filterPanelIcon = $('#filter-panel-icon');
const filterBadge = $('#filter-badge');
const quickFree = $('#quick-free');
const quickFreeCount = $('#quick-free-count');
const FILTER_KEYS = ['category', 'entry', 'channel', 'prize', 'scale', 'difficulty', 'status'];

/* ---------- 알림 ---------- */
let toastTimer;
function toast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3400);
}

/* ---------- 캘린더 파일 ---------- */
function downloadIcs(id) {
  const ev = events.find((x) => x.id === id);
  if (!ev) return;
  const text = icsFor(ev);
  if (!text) { toast('마감일이 없어 일정을 만들 수 없습니다.'); return; }
  const blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `eventpick-${id}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  toast('캘린더 파일(.ics)을 내려받았어요. 열면 마감일과 발표일이 등록됩니다.');
}

function copyLink(btn) {
  const url = btn.dataset.copy;
  const done = () => {
    const label = btn.innerHTML;
    btn.innerHTML = '<span aria-hidden="true">✓</span> 복사됨';
    setTimeout(() => { btn.innerHTML = label; }, 1800);
    toast('이벤트 링크를 복사했어요.');
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done, () => fallbackCopy(url, done));
  } else {
    fallbackCopy(url, done);
  }
}

function fallbackCopy(text, done) {
  try {
    const input = document.createElement('textarea');
    input.value = text;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    input.remove();
    done();
  } catch (e) {
    toast('링크를 복사하지 못했습니다. 주소창의 주소를 복사해 주세요.');
  }
}

/* ---------- 저장값 ---------- */
function loadSet(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return new Set(Array.isArray(v) ? v : []);
  } catch (e) {
    return new Set();
  }
}
function saveSet(key, set) {
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch (e) { /* 저장 불가 환경 무시 */ }
}
saved = loadSet(LS.saved);
done = loadSet(LS.done);

/* ---------- 테마 ---------- */
const themeBtn = $('#theme-toggle');
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const dark = theme === 'dark';
  themeBtn.setAttribute('aria-pressed', dark ? 'true' : 'false');
  themeBtn.setAttribute('aria-label', dark ? '라이트 모드로 전환' : '다크 모드로 전환');
  themeBtn.querySelector('.theme-icon').textContent = dark ? '☀️' : '🌙';
  themeBtn.querySelector('.theme-text').textContent = dark ? '라이트' : '다크';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0c0e13' : '#f4f0e6');
}
applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
themeBtn.addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem(LS.theme, next); } catch (e) {}
});

/* ---------- 보기 전환 ---------- */
document.querySelectorAll('.vt-btn').forEach((btn) => {
  btn.addEventListener('click', () => setView(btn.dataset.view));
});
function setView(view) {
  state.view = view === 'list' ? 'list' : 'card';
  document.documentElement.setAttribute('data-view', state.view);
  document.querySelectorAll('.vt-btn').forEach((b) => {
    const on = b.dataset.view === state.view;
    b.classList.toggle('is-on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  try { localStorage.setItem(LS.view, state.view); } catch (e) {}
  render();
}
setView(document.documentElement.getAttribute('data-view') === 'list' ? 'list' : 'card');

/* ---------- 렌더 ---------- */
function render() {
  const filtered = sortEvents(filterEvents(events, { ...state, saved, done }), state.sort);
  const opts = { saved, done };
  cardsEl.dataset.view = state.view;
  const parts = [];
  const partnerAt = new Map(partnerInsertPositions(filtered.length, partnerNews.length).map((pos, i) => [pos, i]));
  filtered.forEach((ev, i) => {
    // 목록 중간(7번째 카드 앞)에 광고 자리 하나 — 슬롯 ID가 설정되어 있을 때만 보입니다.
    if (i === 6 && filtered.length > 7) {
      parts.push(`<aside class="ad-slot ad-mid" data-ad="mid" aria-label="광고" hidden><ins class="adsbygoogle" style="display:block" data-ad-client="ca-pub-9904013117542370" data-ad-format="auto" data-full-width-responsive="true"></ins></aside>`);
    }
    if (partnerAt.has(i)) parts.push(partnerCardHtml(partnerNews[partnerAt.get(i)]));
    parts.push(state.view === 'list' ? renderRow(ev, opts) : renderCard(ev, opts));
  });
  cardsEl.innerHTML = parts.join('');
  const mine = state.status === '내 찜·참여완료';
  const freeNote = state.free ? ' · <span class="count-free">🎁 무료 추첨·응모만</span>' : '';
  countEl.innerHTML = `전체 <b>${events.length}</b>건 중 <b>${filtered.length}</b>건 표시${mine ? ` · 찜 ${saved.size} · 참여완료 ${done.size}` : ''}${freeNote}`;
  const activeFilters = FILTER_KEYS.filter((k) => state[k] !== '전체').length + (state.free ? 1 : 0);
  if (filterBadge) {
    filterBadge.textContent = String(activeFilters);
    filterBadge.hidden = activeFilters === 0;
  }
  emptyEl.hidden = filtered.length !== 0;
  emptyEl.textContent = mine
    ? '아직 찜하거나 참여 완료로 표시한 이벤트가 없습니다. 카드의 ♡·✓ 버튼으로 기록해 두세요.'
    : '조건에 맞는 이벤트가 없습니다. 검색어나 필터를 바꿔 보세요.';
  renderSpots();
  renderStats();
  mountAds(cardsEl).catch(() => {});
}

function renderSpots() {
  const list = hotEvents(events).slice(0, 8);
  if (!list.length) { spotStrip.hidden = true; return; }
  spotStrip.hidden = false;
  spotsEl.innerHTML = list.map((ev) => renderSpot(ev)).join('');
}

function renderStats() {
  const s = summarize(events);
  const stats = document.querySelectorAll('.hero-stats .stat b');
  if (stats.length >= 4) {
    stats[0].textContent = String(s.total);
    stats[1].textContent = String(s.soon);
    stats[2].textContent = String(s.contest);
    stats[3].textContent = String(s.corp);
  }
}

/* ---------- 이벤트 처리 ---------- */
function bump(kind, id) {
  const set = kind === 'fav' ? saved : done;
  const key = kind === 'fav' ? LS.saved : LS.done;
  if (set.has(id)) set.delete(id); else set.add(id);
  saveSet(key, set);
  const ev = events.find((e) => e.id === id);
  if (ev && dialog.open) detailBody.innerHTML = renderDetail(ev, { saved, done });
  render();
}

document.addEventListener('click', (e) => {
  const openBtn = e.target.closest('[data-open]');
  if (openBtn) { openDetail(openBtn.dataset.open); return; }
  const favBtn = e.target.closest('[data-fav]');
  if (favBtn) { bump('fav', favBtn.dataset.fav); return; }
  const doneBtn = e.target.closest('[data-done]');
  if (doneBtn) { bump('done', doneBtn.dataset.done); return; }
  const icsBtn = e.target.closest('[data-ics]');
  if (icsBtn) { downloadIcs(icsBtn.dataset.ics); return; }
  const copyBtn = e.target.closest('[data-copy]');
  if (copyBtn) { copyLink(copyBtn); return; }
  if (e.target === dialog) closeDetail();
});

function openDetail(id) {
  const ev = events.find((x) => x.id === id);
  if (!ev) return;
  detailBody.innerHTML = renderDetail(ev, { saved, done });
  mountAds(detailBody).catch(() => {});
  if (typeof dialog.showModal === 'function') {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute('open', '');
  }
  history.replaceState(null, '', `#${encodeURIComponent(id)}`);
}

function closeDetail() {
  if (dialog.open && typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
}
dialog.addEventListener('cancel', (e) => { e.preventDefault(); closeDetail(); });
dialog.addEventListener('close', () => {
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
});

/* ---------- 검색·필터 ---------- */
function update(kind, value) {
  state[kind] = value;
  if (kind === 'q') clearQ.hidden = !value;
  render();
}$('#q').addEventListener('input', (e) => update('q', e.target.value));
clearQ.addEventListener('click', () => { $('#q').value = ''; update('q', ''); $('#q').focus(); });
$('#sort').addEventListener('change', (e) => update('sort', e.target.value));

/* 검색·필터 패널 — 첫 진입은 접힌 상태(목록을 넓게), 바를 누르면 펼치고 다시 접습니다. */
if (filterPanelToggle && filterPanel) {
  filterPanelToggle.addEventListener('click', () => {
    const open = filterPanel.hidden;
    filterPanel.hidden = !open;
    filterPanelToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (filterPanelLabel) filterPanelLabel.textContent = open ? '검색·필터 접기' : '검색·필터 펼치기';
    if (filterPanelIcon) filterPanelIcon.textContent = open ? '▲' : '🔍';
  });
}

/* 🎁 무료 추첨·응모만 — 구매·결제가 필요한 할인 행사를 빼고 응모형만 보는 원클릭 필터 */
function setFree(on) {
  state.free = Boolean(on);
  if (quickFree) {
    quickFree.classList.toggle('is-on', state.free);
    quickFree.setAttribute('aria-pressed', state.free ? 'true' : 'false');
  }
  render();
}
if (quickFree) quickFree.addEventListener('click', () => setFree(!state.free));

function renderQuickCount() {
  if (!quickFreeCount) return;
  quickFreeCount.textContent = String(events.filter((ev) => isFreeEntry(ev)).length);
}

document.querySelectorAll('.pills').forEach((group) => {
  group.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    group.querySelectorAll('.pill').forEach((b) => b.classList.toggle('is-on', b === btn));
    update(group.dataset.group, btn.dataset.value);
  });
});

$('#reset').addEventListener('click', () => {
  $('#q').value = '';
  $('#sort').value = 'deadline';
  clearQ.hidden = true;
  document.querySelectorAll('.pills').forEach((group) => {
    group.querySelectorAll('.pill').forEach((b) => b.classList.toggle('is-on', b.dataset.value === '전체'));
  });
  if (quickFree) { quickFree.classList.remove('is-on'); quickFree.setAttribute('aria-pressed', 'false'); }
  Object.assign(state, {
    q: '', category: '전체', entry: '전체', channel: '전체', prize: '전체', scale: '전체', difficulty: '전체',
    status: '전체', sort: 'deadline', free: false,
  });
  render();
});

/* ---------- 시작 ---------- */
async function boot() {
  // 추천 이슈(제휴)는 목록을 막지 않도록 따로 불러오고, 도착하면 목록만 다시 그랍니다.
  loadPartnerNews(10).then((list) => {
    if (!list.length) return;
    partnerNews = list;
    if (events.length) render();
  });
  try {
    const res = await fetch('/data/events.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(String(res.status));
    const payload = await res.json();
    events = Array.isArray(payload) ? payload : payload.events;
    renderQuickCount();
    render();
    const hash = decodeURIComponent(location.hash.replace('#', ''));
    if (hash) openDetail(hash);
  } catch (err) {
    errEl.hidden = false;
    countEl.textContent = '목록을 불러오지 못했습니다';
    console.error('events load failed', err);
  }
}

boot().then(() => console.log(`이벤트픽 · 기준일 ${todayKST()} · 총 ${events.length}건`));
mountAds(document).catch(() => {});
