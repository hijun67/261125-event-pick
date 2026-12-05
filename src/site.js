// 소개·개인정보처리방침·이용약관 같은 정적 페이지용 공통 스크립트.
// 테마 토글, 문의 폼 접수(POST /api/contact)를 담당합니다. 광고 자리는 /ads.js 가 채웁니다.
import '/ads.js';

const $ = (sel) => document.querySelector(sel);

/* ---------- 테마 ---------- */
const themeBtn = $('#theme-toggle');
if (themeBtn) {
  const apply = (theme) => {
    document.documentElement.setAttribute('data-theme', theme);
    const dark = theme === 'dark';
    themeBtn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    themeBtn.setAttribute('aria-label', dark ? '라이트 모드로 전환' : '다크 모드로 전환');
    const icon = themeBtn.querySelector('.theme-icon');
    const text = themeBtn.querySelector('.theme-text');
    if (icon) icon.textContent = dark ? '☀️' : '🌙';
    if (text) text.textContent = dark ? '라이트' : '다크';
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0c0e13' : '#f4f1ea');
  };
  apply(document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  themeBtn.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    apply(next);
    try { localStorage.setItem('eventpick.theme.v1', next); } catch (e) { /* 저장 불가 환경 무시 */ }
  });
}

/* ---------- 문의 폼 ---------- */
const form = $('#contact-form');
if (form) {
  const msg = $('#contact-msg');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const button = form.querySelector('button[type="submit"]');
    msg.textContent = '';
    msg.classList.remove('is-ok');
    const payload = {
      name: form.name.value,
      email: form.email.value,
      message: form.message.value,
      website: form.website ? form.website.value : '',
    };
    if (!payload.message.trim()) { msg.textContent = '문의 내용을 적어 주세요.'; return; }
    button.disabled = true;
    try {
      const res = await fetch('/api/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.message || '문의를 접수하지 못했습니다.');
      form.reset();
      msg.classList.add('is-ok');
      msg.textContent = '문의를 접수했습니다. 확인 후 사이트 공지 또는 남겨 주신 이메일로 답변드립니다.';
    } catch (err) {
      msg.textContent = err.message;
    } finally {
      button.disabled = false;
    }
  });
}
