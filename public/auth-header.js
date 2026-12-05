// 상단 헤더 계정 영역.
// 비로그인: [로그인] [회원가입]  ·  로그인: [👤 이름] [🔐 내 응모함] [로그아웃]
// 모든 페이지가 같은 마크업(#top-auth)을 쓰고, 이 파일은 /api/auth/me 결과로 상태만 바꿉니다.
// 기본 마크업은 '비로그인' 상태라서, 자바스크립트가 늦게 실행돼도 맨 위에 로그인·회원가입이 먼저 보입니다.
(function () {
  'use strict';

  var box = document.getElementById('top-auth');
  if (!box) return;

  var guestItems = Array.prototype.slice.call(box.querySelectorAll('[data-auth-guest]'));
  var memberItems = Array.prototype.slice.call(box.querySelectorAll('[data-auth-member]'));
  var nameEl = box.querySelector('[data-auth-name]');

  function render(member, name) {
    box.setAttribute('data-auth', member ? 'member' : 'guest');
    guestItems.forEach(function (el) { el.hidden = member; });
    memberItems.forEach(function (el) { el.hidden = !member; });
    if (member && nameEl) {
      nameEl.textContent = name || '회원';
      nameEl.title = (name || '회원') + '님 · 내 응모함';
    }
  }

  function refresh() {
    return fetch('/api/auth/me', { cache: 'no-store', credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) { render(false); return null; }
        return res.json().then(function (body) {
          var user = (body && body.user) || {};
          render(true, user.name || user.loginId);
          return user;
        });
      })
      .catch(function () { render(false); return null; });
  }

  var logout = box.querySelector('[data-auth-logout]');
  if (logout) {
    logout.addEventListener('click', function () {
      var label = logout.textContent;
      logout.disabled = true;
      logout.textContent = '로그아웃 중…';
      fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
      })
        .catch(function () { /* 세션이 이미 만료돼도 화면은 로그아웃 상태로 맞춥니다 */ })
        .then(function () {
          render(false);
          window.location.reload();
          logout.textContent = label;
        });
    });
  }

  // 로그인·회원가입 화면(mybox.js)이 성공 직후 헤더를 함께 바꿀 때 씁니다.
  window.EventPickAuth = {
    refresh: refresh,
    setUser: function (user) {
      if (user) render(true, user.name || user.loginId);
      else render(false);
    },
  };

  refresh();
})();
