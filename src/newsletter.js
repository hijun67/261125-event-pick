// 📬 뉴스레터 구독 폼 — 목록·상세 페이지 아래에 붙는 공통 스크립트.
// 서버(/api/newsletter/subscribe)가 형식·수신 동의·허니팟·요청 제한을 모두 다시 검사합니다.
const form = document.getElementById('newsletter-form');
const msg = document.getElementById('newsletter-msg');

function say(text, kind = 'error') {
  if (!msg) return;
  msg.textContent = text;
  msg.classList.toggle('is-ok', kind === 'ok');
  msg.classList.toggle('is-note', kind === 'note');
  msg.classList.toggle('is-error', kind === 'error');
}

if (form) {
  const emailInput = form.querySelector('input[name="email"]');
  const agreeInput = form.querySelector('input[name="agree"]');
  const honeypot = form.querySelector('input[name="website"]');
  const button = form.querySelector('button[type="submit"]');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = String(emailInput && emailInput.value || '').trim();
    if (!email) {
      say('이메일 주소를 입력해 주세요.');
      emailInput?.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      say('이메일 형식이 올바르지 않습니다.');
      emailInput?.focus();
      return;
    }
    if (!agreeInput || !agreeInput.checked) {
      say('이벤트 소식 이메일 수신에 동의해 주셔야 구독할 수 있습니다.');
      agreeInput?.focus();
      return;
    }

    const label = button ? button.textContent : '';
    if (button) { button.disabled = true; button.textContent = '보내는 중…'; }
    say('', 'note');
    try {
      const res = await fetch('/api/newsletter/subscribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          email,
          agree: true,
          consent: true,
          source: form.dataset.source || '',
          website: honeypot ? honeypot.value : '',
        }),
      });
      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      if (!res.ok) {
        say((body && body.message) || '구독 신청을 보내지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
        return;
      }
      if (body && body.alreadySubscribed) {
        say(body.message || '이미 구독 중인 이메일입니다.', 'note');
        return;
      }
      say((body && body.message) || '구독했습니다. 다음 소식부터 마감 임박 이벤트를 보내 드립니다.', 'ok');
      if (emailInput) emailInput.value = '';
      if (agreeInput) agreeInput.checked = false;
    } catch (err) {
      say('네트워크 오류로 구독 신청을 보내지 못했습니다. 잠시 뒤 다시 시도해 주세요.');
    } finally {
      if (button) { button.disabled = false; button.textContent = label; }
    }
  });
}
