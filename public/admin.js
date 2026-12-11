import { escapeHtml } from '/lib.mjs?v=3afd4edd86';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const toastEl = $('#toast');
let toastTimer;
function toast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3600);
}

/* ---------- 테마 ---------- */
const themeBtn = $('#theme-toggle');
function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const dark = theme === 'dark';
  themeBtn.setAttribute('aria-pressed', dark ? 'true' : 'false');
  themeBtn.setAttribute('aria-label', dark ? '라이트 모드로 전환' : '다크 모드로 전환');
  $('.theme-icon', themeBtn).textContent = dark ? '☀️' : '🌙';
  $('.theme-text', themeBtn).textContent = dark ? '라이트' : '다크';
}
applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
themeBtn.addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem('eventpick.theme.v1', next); } catch (e) { /* 저장 불가 환경 무시 */ }
});

/* ---------- API ---------- */
class ApiFailure extends Error {
  constructor(status, body) {
    super((body && body.message) || `요청 실패 (${status})`);
    this.status = status;
    this.body = body || {};
  }
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) },
  });
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  if (!res.ok) throw new ApiFailure(res.status, body);
  return body;
}

/* ---------- 화면 상태 ---------- */
const state = { user: null, overview: null, members: [], subs: [], settings: null, contacts: [], newsletter: { counts: {}, items: [] }, search: '', owner: '', nlSearch: '' };
const gate = $('#admin-gate');
const forbidden = $('#admin-forbidden');
const app = $('#admin-app');

function fmtDate(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}.${Number(m[2])}.${Number(m[3])}` : '';
}

function fmtApplied(value) {
  const v = String(value || '');
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return v || '—';
  const date = `${m[1]}.${Number(m[2])}.${Number(m[3])}`;
  return m[4] ? `${date} ${m[4]}:${m[5]}` : date;
}

function providerLabel(provider) {
  return { local: '아이디', google: '구글', naver: '네이버', kakao: '카카오' }[provider] || provider || '—';
}

function statusPill(status) {
  const cls = { 응모완료: 'st-done', 발표대기: 'st-wait', 당첨: 'st-win', 미당첨: 'st-lose' }[status] || 'st-wait';
  return `<span class="status-pill ${cls}">${escapeHtml(status || '—')}</span>`;
}

/* ---------- 로그인 화면 ---------- */
function showGate(message = '') {
  state.user = null;
  gate.hidden = false;
  forbidden.hidden = true;
  app.hidden = true;
  $('#admin-login-msg').textContent = message;
  $('#admin-id').focus();
}

function showForbidden(user) {
  gate.hidden = true;
  app.hidden = true;
  forbidden.hidden = false;
  $('#admin-forbidden-sub').textContent = `${user.name || user.loginId}(${user.loginId}) 계정은 관리자가 아닙니다.`;
}

async function showApp(user) {
  state.user = user;
  gate.hidden = true;
  forbidden.hidden = true;
  app.hidden = false;
  $('#admin-sub').textContent = `${user.name || user.loginId}(${user.loginId}) · 관리자`;
  await refreshAll();
}

$('#admin-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#admin-login-form button[type="submit"]');
  btn.disabled = true;
  try {
    await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: $('#admin-id').value, password: $('#admin-pw').value }),
    });
    $('#admin-pw').value = '';
    await boot(true);
  } catch (err) {
    $('#admin-login-msg').textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* 만료된 세션도 그대로 처리 */ }
  state.user = null;
  showGate('로그아웃했습니다.');
}
$('#admin-logout').addEventListener('click', logout);
$('#admin-logout-2').addEventListener('click', logout);
$('#admin-refresh').addEventListener('click', () => refreshAll(true));

/* ---------- 탭 ---------- */
$$('.admin-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    $$('.admin-tab').forEach((t) => {
      const on = t === tab;
      t.classList.toggle('is-on', on);
      t.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('.admin-panel').forEach((panel) => { panel.hidden = panel.dataset.panel !== tab.dataset.panel; });
  });
});

/* ---------- 데이터 ---------- */
async function refreshAll(notify = false) {
  $('#admin-sub').textContent = `${state.user.name || state.user.loginId}(${state.user.loginId}) · 불러오는 중…`;
  try {
    const [overview, members, subs, settings, contacts, newsletter] = await Promise.all([
      api('/api/admin/overview'),
      api('/api/admin/members'),
      api('/api/admin/submissions'),
      api('/api/admin/settings'),
      api('/api/admin/contacts'),
      api('/api/admin/newsletter/subscribers').catch(() => null),
    ]);
    state.overview = overview;
    state.members = members.members || [];
    state.subs = subs.items || [];
    state.settings = settings.settings || {};
    state.contacts = contacts.items || [];
    state.newsletter = newsletter && newsletter.items ? newsletter : { counts: {}, items: [] };
    renderAll();
    if (notify) toast('최신 상태로 새로고침했습니다.');
  } catch (err) {
    if (err.status === 401) { showGate('로그인이 풀렸습니다. 다시 로그인해 주세요.'); return; }
    if (err.status === 403) { showForbidden(state.user || { name: '이 계정', loginId: '' }); return; }
    $('#admin-sub').textContent = err.message;
  }
}

function renderAll() {
  const o = state.overview || {};
  const s = o.stats || {};
  $('#admin-sub').textContent = `${state.user.name || state.user.loginId}(${state.user.loginId}) · 관리자`;
  $('#admin-stats').innerHTML = [
    { label: '회원', value: s.members || 0, cls: 'all' },
    { label: '소셜 회원', value: s.socialMembers || 0, cls: 'st-done' },
    { label: '관리자', value: s.admins || 0, cls: 'st-win' },
    { label: '응모 기록', value: s.submissions || 0, cls: 'st-wait' },
    { label: '증빙 이미지', value: s.images || 0, cls: '' },
    { label: '문의', value: s.contacts || 0, cls: '' },
    { label: '📬 구독자', value: (o.newsletter && o.newsletter.active) || s.subscribers || 0, cls: 'st-done' },
  ].map((c) => `<div class="box-stat ${c.cls}"><b>${Number(c.value).toLocaleString('ko-KR')}</b><span>${escapeHtml(c.label)}</span></div>`).join('');

  const providers = o.providers || {};
  $('#admin-providers').innerHTML = ['google', 'naver', 'kakao'].map((p) => `
    <li><span>${providerLabel(p)}</span><b class="${providers[p] ? 'is-on' : 'is-off'}">${providers[p] ? '연결됨' : '키 등록 대기'}</b></li>`).join('');

  const ads = o.ads || {};
  const slots = ads.slots || {};
  const filled = ['top', 'mid', 'detail'].filter((k) => slots[k]).length;
  $('#admin-ads-status').innerHTML = [
    `<li><span>광고 게재</span><b class="${ads.enabled ? 'is-on' : 'is-off'}">${ads.enabled ? '켜짐' : '꺼짐'}</b></li>`,
    `<li><span>광고 슬롯</span><b class="${filled ? 'is-on' : 'is-off'}">${filled} / 3 설정됨</b></li>`,
    `<li><span>회원제</span><b class="is-on">${o.membership && o.membership.mode === 'free' ? '무료 회원제(광고 기반)' : '무료 회원제'}</b></li>`,
  ].join('');

  renderRecent(o.recent || []);
  renderMembers();
  renderOwnerOptions();
  renderSubs();
  fillSettings(state.settings);
  renderNewsletter();
  renderContacts();
}

function renderRecent(rows) {
  $('#admin-recent-count').textContent = rows.length ? `최근 ${rows.length}건` : '';
  if (!rows.length) {
    $('#admin-recent').innerHTML = '<tbody><tr><td class="admin-empty">아직 응모 기록이 없습니다.</td></tr></tbody>';
    return;
  }
  $('#admin-recent').innerHTML = `<thead><tr><th>응모일</th><th>회원</th><th>이벤트</th><th>상태</th><th>증빙</th></tr></thead><tbody>${rows.map((r) => `
    <tr>
      <td class="nowrap">${escapeHtml(fmtApplied(r.appliedAt))}</td>
      <td>${escapeHtml(r.ownerName || '')}<small>${escapeHtml(providerLabel(r.ownerProvider))}</small></td>
      <td class="admin-wide"><a href="#" data-sub="${escapeHtml(r.id)}" data-user="${escapeHtml(r.userId)}">${escapeHtml(r.eventName)}</a></td>
      <td>${statusPill(r.status)}</td>
      <td class="nowrap">${(r.images || []).length}장</td>
    </tr>`).join('')}</tbody>`;
}

function renderMembers() {
  const q = state.search.toLowerCase();
  const rows = state.members.filter((m) => !q || [m.name, m.loginId, m.email].some((v) => String(v || '').toLowerCase().includes(q)));
  $('#admin-member-count').textContent = `${state.members.length}명${q ? ` · 검색 ${rows.length}명` : ''}`;
  if (!rows.length) {
    $('#admin-members').innerHTML = '<tbody><tr><td class="admin-empty">조건에 맞는 회원이 없습니다.</td></tr></tbody>';
    return;
  }
  $('#admin-members').innerHTML = `<thead><tr><th>이름</th><th>로그인</th><th>이메일</th><th>가입</th><th>응모</th><th>권한</th></tr></thead><tbody>${rows.map((m) => `
    <tr>
      <td>${escapeHtml(m.name)}${m.role === 'admin' ? ' <span class="role-badge">관리자</span>' : ''}</td>
      <td><code>${escapeHtml(m.loginId)}</code><small>${escapeHtml(providerLabel(m.provider))}</small></td>
      <td>${m.email ? escapeHtml(m.email) : '<span class="muted">—</span>'}</td>
      <td class="nowrap">${escapeHtml(fmtDate(m.createdAt))}</td>
      <td class="nowrap">${Number(m.submissions || 0)}건</td>
      <td class="nowrap">${m.roleSource === 'owner'
        ? '<span class="muted">고정 관리자</span>'
        : `<select class="admin-input admin-role" data-user="${escapeHtml(m.id)}" aria-label="${escapeHtml(m.name)} 권한">
            <option value="member"${m.role === 'member' ? ' selected' : ''}>일반 회원</option>
            <option value="admin"${m.role === 'admin' ? ' selected' : ''}>관리자</option>
          </select>`}</td>
    </tr>`).join('')}</tbody>`;
}

function renderOwnerOptions() {
  const select = $('#admin-sub-owner');
  const current = select.value;
  select.innerHTML = `<option value="">전체 회원 (${state.subs.length}건)</option>${state.members.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)} · ${escapeHtml(m.loginId)} (${m.submissions})</option>`).join('')}`;
  select.value = current || state.owner || '';
}

function renderSubs() {
  const rows = state.owner ? state.subs.filter((r) => r.userId === state.owner) : state.subs;
  $('#admin-sub-count').textContent = `${rows.length}건`;
  if (!rows.length) {
    $('#admin-subs').innerHTML = '<tbody><tr><td class="admin-empty">응모 기록이 없습니다.</td></tr></tbody>';
    return;
  }
  $('#admin-subs').innerHTML = `<thead><tr><th>응모일</th><th>회원</th><th>이벤트</th><th>주최</th><th>상태</th><th>발표일</th><th>답변</th><th>증빙</th></tr></thead><tbody>${rows.map((r) => `
    <tr>
      <td class="nowrap">${escapeHtml(fmtApplied(r.appliedAt))}</td>
      <td>${escapeHtml(r.ownerName)}<small>${escapeHtml(r.ownerLoginId)}</small></td>
      <td class="admin-wide"><a href="#" data-sub="${escapeHtml(r.id)}" data-user="${escapeHtml(r.userId)}">${escapeHtml(r.eventName)}</a></td>
      <td>${escapeHtml(r.organizer || '—')}</td>
      <td>${statusPill(r.status)}</td>
      <td class="nowrap">${escapeHtml(fmtDate(r.announceDate) || '—')}</td>
      <td class="nowrap">${r.hasAnswer ? '있음' : '—'}</td>
      <td class="nowrap">${(r.images || []).length}장</td>
    </tr>`).join('')}</tbody>`;
}

$('#admin-member-search').addEventListener('input', (e) => {
  state.search = e.target.value;
  renderMembers();
});

$('#admin-sub-owner').addEventListener('change', (e) => {
  state.owner = e.target.value;
  renderSubs();
});

/* ---------- 회원 권한 변경 ---------- */
document.addEventListener('change', async (e) => {
  const select = e.target.closest('.admin-role');
  if (!select) return;
  const userId = select.dataset.user;
  const member = state.members.find((m) => m.id === userId);
  const role = select.value;
  if (!member) return;
  const label = role === 'admin' ? '관리자로 지정' : '일반 회원으로 내리기';
  if (!confirm(`${member.name}(${member.loginId}) 계정을 ${label}할까요?`)) {
    select.value = member.role;
    return;
  }
  select.disabled = true;
  try {
    await api('/api/admin/role', { method: 'POST', body: JSON.stringify({ userId, role }) });
    member.role = role;
    member.roleSource = role === 'admin' ? 'assigned' : '';
    renderMembers();
    toast(`${member.name} 계정을 ${label}했습니다.`);
  } catch (err) {
    select.value = member.role;
    toast(err.message);
  } finally {
    select.disabled = false;
  }
});

/* ---------- 응모 상세 ---------- */
const dialog = $('#admin-sub-dialog');
document.addEventListener('click', async (e) => {
  const link = e.target.closest('[data-sub]');
  if (!link) return;
  e.preventDefault();
  const id = link.dataset.sub;
  const userId = link.dataset.user;
  try {
    const body = await api(`/api/admin/submission?userId=${encodeURIComponent(userId)}&id=${encodeURIComponent(id)}`);
    renderSubDetail({ ...(body.item || {}), userId });
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  } catch (err) {
    toast(err.message);
  }
});

function renderSubDetail(item) {
  const thumbs = (item.images || []).map((img, i) => `
    <a class="thumb" href="/api/admin/image?userId=${encodeURIComponent(item.userId || '')}&id=${encodeURIComponent(item.id)}&idx=${i}" target="_blank" rel="noopener noreferrer" aria-label="${escapeHtml(img.name || '증빙 이미지')} 새 창으로 열기">
      <img src="/api/admin/image?userId=${encodeURIComponent(item.userId || '')}&id=${encodeURIComponent(item.id)}&idx=${i}" alt="${escapeHtml(img.name || '증빙 이미지')}" loading="lazy" />
    </a>`).join('');
  $('#admin-sub-body').innerHTML = `
    <h2 id="admin-sub-title">${escapeHtml(item.eventName || '응모 상세')}</h2>
    <p class="muted">${escapeHtml(item.organizer || '')} · 응모 ${escapeHtml(fmtApplied(item.appliedAt))} · ${escapeHtml(item.status || '')}</p>
    ${item.url ? `<p><a class="btn btn-ghost btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">원문 ↗</a></p>` : ''}
    ${item.answer ? `<h3>입력한 답변</h3><div class="answer-body">${escapeHtml(item.answer)}</div>` : ''}
    ${item.memo ? `<h3>메모</h3><div class="answer-body">${escapeHtml(item.memo)}</div>` : ''}
    ${thumbs ? `<h3>증빙 이미지</h3><div class="thumbs">${thumbs}</div>` : ''}
  `;
}

/* ---------- 설정 ---------- */
function fillSettings(settings) {
  if (!settings) return;
  $('#ads-enabled').checked = settings.adsEnabled !== false;
  const slots = settings.adSlots || {};
  $('#slot-top').value = slots.top || '';
  $('#slot-mid').value = slots.mid || '';
  $('#slot-detail').value = slots.detail || '';
  $('#admin-settings-updated').textContent = settings.updatedAt
    ? `마지막 저장 ${new Date(settings.updatedAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}${settings.updatedBy ? ` · ${settings.updatedBy}` : ''}`
    : '아직 저장한 설정이 없습니다(기본: 광고 켜짐, 슬롯 없음).';
}

$('#admin-settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#admin-settings-msg');
  msg.textContent = '';
  const button = $('#admin-settings-form button[type="submit"]');
  button.disabled = true;
  try {
    const body = await api('/api/admin/settings', {
      method: 'POST',
      body: JSON.stringify({
        adsEnabled: $('#ads-enabled').checked,
        adSlots: { top: $('#slot-top').value, mid: $('#slot-mid').value, detail: $('#slot-detail').value },
      }),
    });
    state.settings = body.settings;
    fillSettings(body.settings);
    msg.classList.add('is-ok');
    msg.textContent = '설정을 저장했습니다. 사이트에 바로 반영됩니다.';
    toast('광고·회원제 설정을 저장했습니다.');
  } catch (err) {
    msg.textContent = err.message;
  } finally {
    button.disabled = false;
  }
});

/* ---------- 📬 뉴스레터 구독자 ---------- */
function renderNewsletter() {
  const nl = state.newsletter || { counts: {}, items: [] };
  const counts = nl.counts || {};
  const items = nl.items || [];
  const q = state.nlSearch.toLowerCase();
  const rows = items.filter((r) => !q || String(r.email || '').toLowerCase().includes(q));
  $('#admin-nl-count').textContent = `${Number(counts.total || items.length)}명 · 활성 ${Number(counts.active || 0)}명`;
  $('#admin-nl-stats').innerHTML = [
    { label: '전체', value: counts.total || 0 },
    { label: '구독중', value: counts.active || 0 },
    { label: '해지', value: counts.unsubscribed || 0 },
  ].map((c) => `<span class="admin-nl-stat"><b>${Number(c.value).toLocaleString('ko-KR')}</b>${escapeHtml(c.label)}</span>`).join('')
    + (items.length ? `<span class="admin-nl-stat">최근 구독 <b>${escapeHtml(fmtApplied((items[0] || {}).subscribedAt) || '—')}</b></span>` : '');
  if (!rows.length) {
    $('#admin-nl-table').innerHTML = `<tbody><tr><td class="admin-empty">${q ? '검색에 맞는 구독자가 없습니다.' : '아직 구독자가 없습니다. 목록·상세 페이지의 구독 폼으로 받은 이메일이 여기에 쌓입니다.'}</td></tr></tbody>`;
    return;
  }
  $('#admin-nl-table').innerHTML = `<thead><tr><th>이메일</th><th>구독일시</th><th>상태</th><th>해지일시</th><th>관리</th></tr></thead><tbody>${rows.map((r) => `
    <tr>
      <td>${escapeHtml(r.email)}</td>
      <td class="nowrap">${escapeHtml(fmtApplied(r.subscribedAt) || '—')}</td>
      <td class="nowrap">${r.status === 'unsubscribed'
        ? '<span class="status-pill st-lose">해지</span>'
        : '<span class="status-pill st-done">구독중</span>'}</td>
      <td class="nowrap">${r.unsubscribedAt ? escapeHtml(fmtApplied(r.unsubscribedAt)) : '<span class="muted">—</span>'}</td>
      <td class="nowrap"><button type="button" class="btn btn-ghost btn-sm admin-nl-del" data-nl-id="${escapeHtml(r.id)}" data-email="${escapeHtml(r.email)}">삭제</button></td>
    </tr>`).join('')}</tbody>`;
}

$('#admin-nl-search').addEventListener('input', (e) => {
  state.nlSearch = e.target.value;
  renderNewsletter();
});

$('#admin-nl-refresh').addEventListener('click', async () => {
  try {
    const body = await api('/api/admin/newsletter/subscribers');
    state.newsletter = body;
    renderNewsletter();
    toast('뉴스레터 구독자 목록을 다시 읽었습니다.');
  } catch (err) {
    toast(err.message);
  }
});

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('.admin-nl-del');
  if (!btn) return;
  const id = btn.dataset.nlId;
  const email = btn.dataset.email || '이 구독자';
  if (!confirm(`${email} 구독자를 목록에서 삭제할까요?\n삭제하면 되돌릴 수 없습니다.`)) return;
  btn.disabled = true;
  try {
    await api(`/api/admin/newsletter/subscribers?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    const items = (state.newsletter.items || []).filter((r) => r.id !== id);
    const unsubscribed = items.filter((r) => r.status === 'unsubscribed').length;
    state.newsletter = { ...state.newsletter, items, count: items.length, counts: { total: items.length, active: items.length - unsubscribed, unsubscribed } };
    renderNewsletter();
    toast(`${email} 구독자를 삭제했습니다.`);
  } catch (err) {
    btn.disabled = false;
    toast(err.message);
  }
});

/* ---------- 문의 ---------- */
function renderContacts() {
  $('#admin-contact-count').textContent = state.contacts.length ? `${state.contacts.length}건` : '';
  if (!state.contacts.length) {
    $('#admin-contacts').innerHTML = '<p class="admin-empty">접수된 문의가 없습니다.</p>';
    return;
  }
  $('#admin-contacts').innerHTML = state.contacts.map((c) => `
    <article class="contact-item">
      <div class="contact-head"><b>${escapeHtml(c.name || '이름 없음')}</b>${c.email ? `<a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>` : '<span class="muted">이메일 없음</span>'}<span class="muted">${new Date(c.createdAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}</span></div>
      <p class="contact-body">${escapeHtml(c.message)}</p>
    </article>`).join('');
}

/* ---------- 시작 ---------- */
const LOGIN_MESSAGES = {
  ok: '소셜 로그인으로 관리자 화면을 열었습니다.',
  joined: '소셜 계정으로 가입한 뒤 관리자 화면으로 왔습니다.',
  oauth_pending: '이 로그인은 서버에 키가 아직 등록되지 않았습니다.',
  cancelled: '소셜 로그인을 취소했습니다.',
  bad_state: '로그인 요청이 만료되었습니다. 다시 시도해 주세요.',
  token_failed: '소셜 로그인 토큰을 받지 못했습니다.',
  userinfo_failed: '소셜 계정 정보를 받지 못했습니다.',
};

async function boot(afterLogin = false) {
  const params = new URLSearchParams(location.search);
  const loginKey = params.get('login');
  if (loginKey) history.replaceState(null, '', location.pathname);
  try {
    const body = await api('/api/auth/me');
    const user = body.user;
    if (!user || user.role !== 'admin') { showForbidden(user || { name: '이 계정', loginId: '' }); return; }
    await showApp(user);
    if (loginKey && LOGIN_MESSAGES[loginKey]) toast(LOGIN_MESSAGES[loginKey]);
    else if (afterLogin) toast('관리자로 로그인했습니다.');
  } catch (err) {
    showGate(loginKey && LOGIN_MESSAGES[loginKey] ? LOGIN_MESSAGES[loginKey] : '');
  }
}

boot();
