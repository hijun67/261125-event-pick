// Google AdSense 광고 슬롯 마운트.
// - 광고 코드(스크립트)는 각 페이지 <head>에 있고, 이 파일은 화면 안의 .ad-slot[data-ad] 자리를 채웁니다.
// - 광고 슬롯 ID는 관리자 화면(/admin → 광고·회원제 설정)에서 넣고 빼며, KV(/api/site/settings)에서 읽습니다.
//   → 슬롯 ID가 없거나 광고가 꺼져 있으면 자리(hidden)를 그대로 숨겨 빈 상자가 남지 않습니다.
// - 심사 전(게시자 계정이 해당 사이트를 승인하기 전)에는 채워지지 않으며, 이때도 오류 없이 조용히 숨습니다.

const FALLBACK = { adsEnabled: false, adSlots: {} };
let cached = null;
let pending = null;

export async function adSettings() {
  if (cached) return cached;
  if (!pending) {
    pending = fetch('/api/site/settings', { cache: 'no-store', credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : FALLBACK))
      .catch(() => FALLBACK)
      .then((body) => {
        cached = {
          adsEnabled: body && body.adsEnabled === true,
          adSlots: (body && body.adSlots) || {},
        };
        return cached;
      });
  }
  return pending;
}

function makeUnit(container) {
  const ins = document.createElement('ins');
  ins.className = 'adsbygoogle';
  ins.style.display = 'block';
  ins.dataset.adClient = 'ca-pub-9904013117542370';
  ins.dataset.adFormat = 'auto';
  ins.dataset.fullWidthResponsive = 'true';
  container.appendChild(ins);
  return ins;
}

/** root 안의 광고 자리(.ad-slot[data-ad])를 설정에 맞춰 채웁니다. */
export async function mountAds(root = document) {
  const slots = root.querySelectorAll ? root.querySelectorAll('.ad-slot[data-ad]') : [];
  if (!slots.length) return;
  const conf = await adSettings();
  if (!conf.adsEnabled) return;
  for (const container of slots) {
    const name = container.dataset.ad;
    const slot = (conf.adSlots || {})[name];
    if (!slot || container.dataset.mounted === '1') continue;
    const unit = container.querySelector('ins.adsbygoogle') || makeUnit(container);
    unit.setAttribute('data-ad-slot', String(slot));
    container.dataset.mounted = '1';
    container.hidden = false;
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch (err) {
      // 광고 스크립트가 막혔거나 아직 준비되지 않은 경우 — 자리만 다시 숨깁니다.
      container.hidden = true;
    }
  }
}

/** 렌더링이 끝난 화면(모달 등)에서 부르기 쉽게 전역에도 둡니다. */
window.epMountAds = mountAds;

// /ads.js 를 불러오기만 한 정적 페이지(상세·소개·약관)에서도 광고 자리가 채워지도록 자동 마운트합니다.
if (typeof document !== 'undefined') {
  const auto = () => mountAds(document).catch(() => {});
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto);
  else auto();
}
