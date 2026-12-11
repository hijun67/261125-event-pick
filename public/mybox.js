import { escapeHtml } from '/lib.mjs?v=6ce99c8757';
import { mountAds } from '/ads.js?v=6ce99c8757';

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
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0c0e13' : '#f4f1ea');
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

/* ---------- 상태 ---------- */
const state = { user: null, items: [], filter: '전체', editingId: null, formImages: [], imagesLoaded: true, gatePassed: false };
const STATUSES = ['응모완료', '발표대기', '당첨', '미당첨'];

const authView = $('#auth-view');
const boxView = $('#box-view');
const gateView = $('#gate-view');
const gateBtn = $('#gate-enter');
const gateArticleEl = $('#gate-article');
const subsEl = $('#subs');
const emptyEl = $('#box-empty');
const loadEl = $('#box-load');

/* ---------- 표시 도우미 ---------- */
function fmtApplied(value) {
  const v = String(value || '');
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/);
  if (!m) return v || '—';
  const date = `${m[1]}.${Number(m[2])}.${Number(m[3])}`;
  return m[4] ? `${date} ${m[4]}:${m[5]}` : date;
}

function fmtDate(value) {
  const m = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}.${Number(m[2])}.${Number(m[3])}` : '';
}

function statusClass(status) {
  return { 응모완료: 'st-done', 발표대기: 'st-wait', 당첨: 'st-win', 미당첨: 'st-lose' }[status] || 'st-wait';
}

function normalizeAppliedInput(value) {
  const v = String(value || '').trim();
  const m = v.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (!m) return v;
  const [, y, mo, d, h, mi] = m;
  const pad = (n) => String(n).padStart(2, '0');
  const base = `${y}-${pad(mo)}-${pad(d)}`;
  return h ? `${base}T${pad(h)}:${mi}` : base;
}

/* ---------- 소셜 로그인 ---------- */
const LOGIN_MESSAGES = {
  ok: '소셜 로그인으로 내 응모함을 열었습니다.',
  joined: '소셜 계정으로 회원가입이 끝났습니다. 이제 내 응모함을 사용할 수 있어요.',
  oauth_pending: '이 로그인은 서버에 키가 아직 등록되지 않았습니다. 아이디·비밀번호로 로그인하거나 아래 회원가입을 이용해 주세요.',
  cancelled: '소셜 로그인을 취소했습니다.',
  missing_code: '소셜 로그인 응답에 인증 코드가 없습니다. 다시 시도해 주세요.',
  bad_state: '로그인 요청이 만료되었습니다. 다시 시도해 주세요.',
  token_failed: '소셜 로그인 토큰을 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  userinfo_failed: '소셜 계정 정보를 받지 못했습니다.',
  signup_failed: '회원 정보를 저장하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
  server_unconfigured: '로그인 서버 설정이 아직 끝나지 않았습니다.',
};

function takeLoginMessage() {
  const params = new URLSearchParams(location.search);
  const key = params.get('login');
  if (!key) return '';
  const provider = params.get('provider') || '';
  const label = { google: '구글', naver: '네이버', kakao: '카카오' }[provider] || '소셜';
  const text = LOGIN_MESSAGES[key] || '';
  history.replaceState(null, '', location.pathname);
  if (!text) return '';
  return key === 'joined' || key === 'ok' ? text : `${label} 로그인: ${text}`;
}

async function setupProviders() {
  const buttons = $$('.social-btn[data-provider]');
  try {
    const res = await fetch('/api/auth/providers', { cache: 'no-store' });
    if (!res.ok) return;
    const body = await res.json();
    const providers = body.providers || {};
    for (const btn of buttons) {
      const key = btn.dataset.provider;
      if (providers[key]) continue;
      btn.classList.add('is-pending');
      btn.setAttribute('aria-disabled', 'true');
      btn.innerHTML = `${btn.innerHTML}<span class="social-badge">준비 중</span>`;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        setAuthMessage(`${btn.textContent.replace('준비 중', '').trim()} — 이 로그인은 서버에 키가 아직 등록되지 않았습니다. 아이디·비밀번호로 로그인해 주세요.`);
      });
    }
  } catch (e) { /* 키 상태를 못 읽어도 버튼은 그대로 둡니다 */ }
}

/* ---------- 인증 화면 ---------- */
function setAuthMessage(text, isError = true) {
  const el = $('#auth-msg');
  el.textContent = text || '';
  el.classList.toggle('is-ok', !isError);
}

function showAuth(message = '') {
  state.user = null;
  authView.hidden = false;
  boxView.hidden = true;
  setAuthMessage(message, false);
  $('#login-id').focus();
}

/* ---------- 계정 정보 · 비밀번호 변경 ---------- */
// 비밀번호 계정(local)만 변경 폼을 보여 주고, 소셜 전용 회원에게는 안내만 남깁니다.
const PROVIDER_LABELS = { local: '아이디·비밀번호 로그인', google: '구글 로그인', naver: '네이버 로그인', kakao: '카카오 로그인' };
const PROVIDER_NAMES = { google: '구글', naver: '네이버', kakao: '카카오' };

function applyAccountPanel(user) {
  const provider = user.provider || 'local';
  const isLocal = provider === 'local';
  $('#account-login').textContent = user.loginId || '—';
  $('#account-provider').textContent = PROVIDER_LABELS[provider] || `${provider} 로그인`;
  $('#pw-panel').hidden = !isLocal;
  $('#pw-social-note').hidden = isLocal;
  if (!isLocal) {
    $('#pw-social-provider').textContent = PROVIDER_NAMES[provider] || '소셜';
    const panel = $('#pw-panel');
    if (panel) panel.open = false;
  }
  const msg = $('#pw-msg');
  msg.textContent = '';
  msg.classList.remove('is-ok');
  $('#pw-form').reset();
}

function setPwMessage(text, isOk = false) {
  const el = $('#pw-msg');
  el.textContent = text || '';
  el.classList.toggle('is-ok', isOk);
}

$('#pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const currentPassword = $('#pw-current').value;
  const newPassword = $('#pw-new').value;
  const confirmPassword = $('#pw-confirm').value;
  if (!currentPassword) { setPwMessage('현재 비밀번호를 입력해 주세요.'); return; }
  if (newPassword.length < 10) { setPwMessage('새 비밀번호는 10자 이상이어야 합니다.'); return; }
  if (!/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) { setPwMessage('새 비밀번호에 영문과 숫자를 모두 넣어 주세요.'); return; }
  if (newPassword !== confirmPassword) { setPwMessage('새 비밀번호와 확인이 서로 다릅니다.'); return; }
  if (newPassword === currentPassword) { setPwMessage('지금 쓰는 비밀번호와 다른 새 비밀번호를 입력해 주세요.'); return; }

  const btn = $('#pw-save');
  btn.disabled = true;
  setPwMessage('');
  try {
    await api('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword, confirmPassword }),
    });
    $('#pw-form').reset();
    setPwMessage('비밀번호를 바꿨습니다. 다음 로그인부터 새 비밀번호를 쓰세요.', true);
    toast('비밀번호를 바꿨습니다.');
  } catch (err) {
    setPwMessage(err.message);
  } finally {
    btn.disabled = false;
  }
});

function showBox(user) {
  state.user = user;
  authView.hidden = true;
  gateView.hidden = true;
  boxView.hidden = false;
  $('#box-title').textContent = `${user.name || user.loginId}님의 응모함`;
  $('#box-sub').textContent = `아이디 ${user.loginId} · 이 화면은 로그인한 본인에게만 보입니다.`;
  applyAccountPanel(user);
  if (window.EventPickAuth) window.EventPickAuth.setUser(user);
}

/* ---------- 입장 게이트 — 세션당 1회, 뉴스픽 기사 1건 보고 입장 ---------- */
let gateArticle = null;

function setGateMessage(text) {
  const el = $('#gate-msg');
  if (el) el.textContent = text || '';
}

function renderGate() {
  const art = gateArticle;
  if (!art) {
    gateArticleEl.hidden = true;
    gateBtn.textContent = '내 응모함 입장하기';
    gateBtn.disabled = false;
    setGateMessage('추천 이슈를 불러오지 못했습니다. 바로 입장하셔도 됩니다.');
    return;
  }
  gateArticleEl.href = art.url;
  $('#gate-article-title').textContent = art.title;
  const summary = $('#gate-article-summary');
  summary.textContent = art.summary || '';
  summary.hidden = !art.summary;
  const img = $('#gate-image');
  if (art.image) {
    img.src = art.image;
    img.alt = art.title;
    img.hidden = false;
  } else {
    img.hidden = true;
  }
  gateArticleEl.hidden = false;
  gateBtn.textContent = '뉴스픽 기사 보고 입장하기';
  gateBtn.disabled = false;
  setGateMessage('기사를 누르면 새 탭에서 열리고, 이 세션에서는 다시 묻지 않습니다. 로그인 후 1시간이 지나면 세션이 끝나고, 다시 로그인할 때 확인합니다.');
}

async function loadGateArticle() {
  try {
    const body = await api('/api/partner/news?limit=1');
    gateArticle = body && Array.isArray(body.articles) && body.articles.length ? body.articles[0] : null;
  } catch (err) {
    gateArticle = null;
  }
  renderGate();
}

function showGate(user) {
  state.user = user;
  authView.hidden = true;
  boxView.hidden = true;
  gateView.hidden = false;
  $('#gate-title').textContent = `📰 ${user.name || user.loginId}님, 오늘의 추천 이슈를 확인하고 내 응모함에 입장해 주세요`;
  gateBtn.disabled = true;
  setGateMessage('추천 이슈를 불러오는 중…');
  loadGateArticle();
}

async function enterBox(openUrl) {
  if (openUrl) {
    try { window.open(openUrl, '_blank', 'noopener'); } catch (e) { /* 팝업 차단 시에는 아래에서 바로 입장 */ }
  }
  gateBtn.disabled = true;
  setGateMessage('입장 확인을 저장하는 중…');
  try {
    await api('/api/auth/gate', { method: 'POST' });
    state.gatePassed = true;
    showBox(state.user);
    await loadSubs();
    toast('내 응모함에 입장했습니다.');
  } catch (err) {
    if (err.status === 401) {
      gateView.hidden = true;
      showAuth('세션이 만료되었습니다. 다시 로그인해 주세요.');
      return;
    }
    gateBtn.disabled = false;
    setGateMessage('입장 확인을 저장하지 못했습니다. 잠시 뒤 다시 눌러 주세요.');
  }
}

gateBtn.addEventListener('click', () => enterBox(gateArticle ? gateArticle.url : ''));
gateArticleEl.addEventListener('click', (e) => {
  e.preventDefault();
  enterBox(gateArticle ? gateArticle.url : '');
});

$('#tab-login').addEventListener('click', () => switchTab('login'));
$('#tab-register').addEventListener('click', () => switchTab('register'));
function switchTab(tab) {
  const login = tab === 'login';
  $('#tab-login').classList.toggle('is-on', login);
  $('#tab-register').classList.toggle('is-on', !login);
  $('#tab-login').setAttribute('aria-selected', login ? 'true' : 'false');
  $('#tab-register').setAttribute('aria-selected', login ? 'false' : 'true');
  $('#login-form').hidden = !login;
  $('#register-form').hidden = login;
  setAuthMessage('');
  const first = login ? $('#login-id') : $('#reg-id');
  if (first && !authView.hidden) first.focus();
}

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#login-form button[type="submit"]');
  btn.disabled = true;
  try {
    const body = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ loginId: $('#login-id').value, password: $('#login-pw').value }),
    });
    $('#login-pw').value = '';
    showGate(body.user);
    await loadSubs();
  } catch (err) {
    setAuthMessage(err.message);
  } finally {
    btn.disabled = false;
  }
});

$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pw = $('#reg-pw').value;
  if (pw !== $('#reg-pw2').value) {
    setAuthMessage('비밀번호가 서로 다릅니다.');
    return;
  }
  const btn = $('#register-form button[type="submit"]');
  btn.disabled = true;
  try {
    const body = await api('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        loginId: $('#reg-id').value,
        name: $('#reg-name').value,
        password: pw,
        email: $('#reg-email').value,
      }),
    });
    $('#register-form').reset();
    showGate(body.user);
    toast('계정을 만들었습니다. 이제 응모 내역을 기록할 수 있어요.');
    await loadSubs();
  } catch (err) {
    setAuthMessage(err.message);
  } finally {
    btn.disabled = false;
  }
});

$('#logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch (e) { /* 이미 만료된 세션도 그대로 로그아웃 처리 */ }
  state.items = [];
  showAuth('로그아웃했습니다.');
  if (window.EventPickAuth) window.EventPickAuth.setUser(null);
});

/* ---------- 목록 ---------- */
async function loadSubs() {
  loadEl.hidden = false;
  loadEl.textContent = '불러오는 중…';
  try {
    const body = await api('/api/submissions');
    state.items = body.items || [];
    loadEl.hidden = true;
    render();
  } catch (err) {
    if (err.status === 401) {
      showAuth('로그인이 풀렸습니다. 다시 로그인해 주세요.');
      return;
    }
    loadEl.textContent = err.message;
    loadEl.hidden = false;
  }
}

function render() {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));  for (const item of state.items) counts[item.status] = (counts[item.status] || 0) + 1;
  $('#box-stats').innerHTML = [
    { key: '전체', n: state.items.length, cls: 'all' },
    ...STATUSES.map((s) => ({ key: s, n: counts[s], cls: statusClass(s) })),
  ].map((c) => `<div class="box-stat ${c.cls}"><b>${c.n}</b><span>${escapeHtml(c.key)}</span></div>`).join('');

  const filtered = state.filter === '전체' ? state.items : state.items.filter((x) => x.status === state.filter);
  $('#box-count').innerHTML = `전체 <b>${state.items.length}</b>건 중 <b>${filtered.length}</b>건 표시`;
  emptyEl.hidden = filtered.length !== 0;
  subsEl.innerHTML = filtered.map(renderSub).join('');
  mountAds(document).catch(() => {});
}

function renderSub(item) {
  const thumbs = (item.images || []).map((img, i) => `
    <button type="button" class="thumb" data-image="${escapeHtml(item.id)}" data-idx="${i}" aria-label="${escapeHtml(img.name || '증빙 이미지')} 확대 보기">
      <img src="/api/submissions/${encodeURIComponent(item.id)}/image/${i}" alt="${escapeHtml(img.name || '증빙 이미지')}" loading="lazy" />
    </button>`).join('');
  const statusOptions = STATUSES.map((s) => `<option value="${s}"${s === item.status ? ' selected' : ''}>${s}</option>`).join('');
  return `
  <article class="sub-card" data-id="${escapeHtml(item.id)}">
    <div class="sub-top">
      <span class="status-pill ${statusClass(item.status)}">${escapeHtml(item.status || '발표대기')}</span>
      <span class="sub-date">응모 ${fmtApplied(item.appliedAt)}</span>
      ${item.announceDate ? `<span class="sub-ann">발표 ${fmtDate(item.announceDate)}</span>` : ''}
    </div>
    <h3 class="sub-title">${escapeHtml(item.eventName)}</h3>
    ${item.organizer ? `<p class="sub-org">${escapeHtml(item.organizer)}</p>` : ''}
    <div class="sub-tools">
      <label class="status-pick">상태
        <select data-status="${escapeHtml(item.id)}" aria-label="${escapeHtml(item.eventName)} 상태 변경">${statusOptions}</select>
      </label>
      ${item.url ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">원문 ↗</a>` : ''}
      <button type="button" class="btn btn-ghost btn-sm" data-edit="${escapeHtml(item.id)}">수정</button>
      <button type="button" class="btn btn-ghost btn-sm danger" data-del="${escapeHtml(item.id)}">삭제</button>
    </div>
    ${item.answer ? `<details class="sub-answer"><summary>입력한 답변 보기 <span class="muted">(${item.answer.length.toLocaleString('ko-KR')}자)</span></summary><div class="answer-body">${escapeHtml(item.answer)}</div></details>` : ''}
    ${item.memo ? `<p class="sub-memo"><b>메모</b> ${escapeHtml(item.memo)}</p>` : ''}
    ${thumbs ? `<div class="thumbs">${thumbs}</div>` : ''}
  </article>`;
}

$('#status-filter').addEventListener('change', (e) => {
  state.filter = e.target.value;
  render();
});

/* ---------- 카드 동작 ---------- */
document.addEventListener('click', (e) => {
  const editBtn = e.target.closest('[data-edit]');
  if (editBtn) { openForm(editBtn.dataset.edit); return; }
  const delBtn = e.target.closest('[data-del]');
  if (delBtn) { removeSub(delBtn.dataset.del); return; }
  const thumb = e.target.closest('[data-image]');
  if (thumb) { openLightbox(thumb.dataset.image, thumb.dataset.idx); return; }
  const lbClose = e.target.closest('#lightbox-close');
  if (lbClose) { closeLightbox(); return; }
});

document.addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-status]');
  if (!sel) return;
  const id = sel.dataset.status;
  const previous = state.items.find((x) => x.id === id)?.status;
  sel.disabled = true;
  try {
    const body = await api(`/api/submissions/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: sel.value }) });
    const idx = state.items.findIndex((x) => x.id === id);
    if (idx >= 0) state.items[idx] = body.item;
    render();
    toast(`상태를 '${sel.value}'로 바꿨습니다.`);
  } catch (err) {
    if (previous) sel.value = previous;
    toast(err.message);
  } finally {
    sel.disabled = false;
  }
});

async function removeSub(id) {
  const item = state.items.find((x) => x.id === id);
  if (!item) return;
  if (!confirm(`'${item.eventName}' 응모 내역을 삭제할까요?\n답변과 증빙 이미지도 함께 지워지며 되돌릴 수 없습니다.`)) return;
  try {
    await api(`/api/submissions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    state.items = state.items.filter((x) => x.id !== id);
    render();
    toast('응모 내역을 삭제했습니다.');
  } catch (err) {
    toast(err.message);
  }
}

/* ---------- 이미지 확대 ---------- */
const lightbox = $('#lightbox');
function openLightbox(id, idx) {
  $('#lightbox-img').src = `/api/submissions/${encodeURIComponent(id)}/image/${Number(idx) || 0}`;
  if (typeof lightbox.showModal === 'function') lightbox.showModal();
  else lightbox.setAttribute('open', '');
}
function closeLightbox() {
  $('#lightbox-img').removeAttribute('src');
  if (lightbox.open && typeof lightbox.close === 'function') lightbox.close();
  else lightbox.removeAttribute('open');
}
lightbox.addEventListener('click', (e) => { if (e.target === lightbox) closeLightbox(); });

/* ---------- 등록·수정 폼 ---------- */
const dialog = $('#sub-dialog');
const form = $('#sub-form');
const imageInput = $('#sub-images');
const previewEl = $('#image-preview');

function openForm(id = null) {
  state.editingId = id;
  state.formImages = [];
  state.imagesLoaded = true;
  form.reset();
  $('#form-msg').textContent = '';
  $('#sub-dialog-title').textContent = id ? '응모 내역 수정' : '새 응모 등록';
  $('#save-sub').textContent = id ? '수정 저장' : '저장';
  const item = id ? state.items.find((x) => x.id === id) : null;
  if (item) {
    form.eventName.value = item.eventName || '';
    form.organizer.value = item.organizer || '';
    form.appliedAt.value = item.appliedAt ? String(item.appliedAt).replace('T', ' ') : '';
    form.status.value = item.status || '발표대기';
    form.announceDate.value = item.announceDate || '';
    form.url.value = item.url || '';
    form.answer.value = item.answer || '';
    form.memo.value = item.memo || '';
    loadExistingImages(item);
  } else {
    form.appliedAt.value = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  }
  renderPreviews();
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
  setTimeout(() => form.eventName.focus(), 40);
}

async function loadExistingImages(item) {
  state.imagesLoaded = false;
  try {
    for (let i = 0; i < (item.images || []).length; i += 1) {
      const res = await fetch(`/api/submissions/${encodeURIComponent(item.id)}/image/${i}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) continue;
      const blob = await res.blob();
      const data = await blobToBase64(blob);
      state.formImages.push({ name: item.images[i].name || `증빙-${i + 1}`, type: blob.type || item.images[i].type, data, existing: true });
    }
    state.imagesLoaded = true;
    renderPreviews();
  } catch (e) {
    state.imagesLoaded = true;
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function renderPreviews() {
  previewEl.innerHTML = state.formImages.map((img, i) => `
    <figure class="preview">
      <img src="data:${escapeHtml(img.type)};base64,${img.data}" alt="${escapeHtml(img.name || `증빙 ${i + 1}`)}" />
      <button type="button" class="preview-del" data-remove-image="${i}" aria-label="${escapeHtml(img.name || '이미지')} 빼기">✕</button>
    </figure>`).join('');
}

$('#image-preview').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-remove-image]');
  if (!btn) return;
  state.formImages.splice(Number(btn.dataset.removeImage), 1);
  renderPreviews();
});

imageInput.addEventListener('change', async () => {
  const picked = [...imageInput.files];
  imageInput.value = '';
  for (const file of picked) {
    if (state.formImages.length >= 3) { toast('이미지는 최대 3장까지 올릴 수 있습니다.'); break; }
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { toast(`${file.name}: PNG·JPG·WEBP·GIF만 올릴 수 있습니다.`); continue; }
    if (file.size > 3 * 1024 * 1024) { toast(`${file.name}: 3MB를 넘습니다.`); continue; }
    const data = await blobToBase64(file);
    state.formImages.push({ name: file.name, type: file.type, data });
  }
  renderPreviews();
});

$('#cancel-sub').addEventListener('click', () => {
  if (dialog.open && typeof dialog.close === 'function') dialog.close();
  else dialog.removeAttribute('open');
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#form-msg');
  msg.textContent = '';
  const payload = {
    eventName: form.eventName.value,
    organizer: form.organizer.value,
    appliedAt: normalizeAppliedInput(form.appliedAt.value),
    status: form.status.value,
    announceDate: form.announceDate.value,
    url: form.url.value,
    answer: form.answer.value,
    memo: form.memo.value,
  };
  if (!payload.eventName.trim()) { msg.textContent = '이벤트명을 적어 주세요.'; return; }
  if (!payload.appliedAt) { msg.textContent = '응모 일시를 YYYY-MM-DD 또는 YYYY-MM-DD HH:MM으로 적어 주세요.'; return; }
  if (!state.editingId || state.imagesLoaded) {
    payload.images = state.formImages.map(({ name, type, data }) => ({ name, type, data }));
  }
  const saveBtn = $('#save-sub');
  saveBtn.disabled = true;
  try {
    const body = state.editingId
      ? await api(`/api/submissions/${encodeURIComponent(state.editingId)}`, { method: 'PATCH', body: JSON.stringify(payload) })
      : await api('/api/submissions', { method: 'POST', body: JSON.stringify(payload) });
    const idx = state.items.findIndex((x) => x.id === body.item.id);
    if (idx >= 0) state.items[idx] = body.item;
    else state.items.unshift(body.item);
    state.items.sort((a, b) => String(b.appliedAt).localeCompare(String(a.appliedAt)));
    if (dialog.open && typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    render();
    toast(state.editingId ? '응모 내역을 수정했습니다.' : '응모 내역을 저장했습니다.');
    state.editingId = null;
  } catch (err) {
    msg.textContent = (err.body && err.body.errors && err.body.errors.join(' ')) || err.message;
  } finally {
    saveBtn.disabled = false;
  }
});

/* ---------- 새 응모 ---------- */
$('#new-sub').addEventListener('click', () => openForm(null));

/* ---------- 시작 ---------- */
(async function boot() {
  setupProviders();
  // 상단 헤더의 [로그인]·[회원가입] 버튼은 /mybox?mode=login|register 로 들어옵니다.
  const mode = new URLSearchParams(location.search).get('mode');
  const loginMessage = takeLoginMessage();
  try {
    const body = await api('/api/auth/me');
    if (body.gatePassed) {
      state.gatePassed = true;
      showBox(body.user);
    } else {
      showGate(body.user);
      if (window.EventPickAuth) window.EventPickAuth.setUser(body.user);
    }
    await loadSubs();
    if (loginMessage) toast(loginMessage);
  } catch (err) {
    showAuth(loginMessage || (err.status === 401 ? '' : err.message));
    if (mode === 'register') switchTab('register');
    else if (mode === 'login') switchTab('login');
    authView.scrollIntoView({ block: 'start' });
  }
  mountAds(document).catch(() => {});
})();
