// The guide page for MELTY BLOOD Act Cadenza Ver.B:
// fills each player's current keys on the A/B/C/D/Q button cards and handles embedded modal controls.

import { load, keysOf, keyLabel, CHANNEL, STORAGE_KEY } from './lib/controls-model.js';
import { isPhoneLike } from './lib/touch-controls.js';
import { applyI18n, resolveUiLanguage, t, watchUiLanguage } from './lib/i18n.js';

if (isPhoneLike()) document.documentElement.classList.add('phone');
applyI18n(document, resolveUiLanguage());

const $ = (id) => document.getElementById(id);
const embedded = new URLSearchParams(location.search).get('embedded') === '1' && window.parent !== window;
// A block body on purpose. Safari runs a call in tail position in module code as a proper tail
// call, which drops this page's frame: the message then reached the game page with the game page
// itself as its source, and lib/controls-host.js, which takes only the overlay's own messages,
// ignored Close (WebKit 18.5 and 27; ActCadenza GitHub issue #1).
const toGame = (action) => { window.parent.postMessage({ type: 'mbac-page', action }, location.origin); };

const SVG_NS = 'http://www.w3.org/2000/svg';
const ARROW_DEG = { ArrowUp: -90, ArrowDown: 90, ArrowLeft: 180, ArrowRight: 0 };
const ARROW_ARIA = { ArrowUp: 'common.arrowUp', ArrowDown: 'common.arrowDown', ArrowLeft: 'common.arrowLeft', ArrowRight: 'common.arrowRight' };

function showButtonKeys() {
  let c;
  try { c = load(); } catch { return; }
  const cap = (code) => {
    const k = document.createElement('kbd');
    if (code && Object.hasOwn(ARROW_DEG, code)) {
      k.title = keyLabel(code);
      k.setAttribute('aria-label', ARROW_ARIA[code] ? t(ARROW_ARIA[code]) : `${code.replace('Arrow', '')} arrow`);
      const s = document.createElementNS(SVG_NS, 'svg');
      s.setAttribute('class', 'mb-arr');
      s.setAttribute('aria-hidden', 'true');
      if (ARROW_DEG[code]) s.style.setProperty('--r', `${ARROW_DEG[code]}deg`);
      const u = document.createElementNS(SVG_NS, 'use');
      u.setAttribute('href', '#mb-arr');
      s.append(u);
      k.append(s);
      return k;
    }
    k.textContent = code ? keyLabel(code) : '—';
    return k;
  };
  for (const el of document.querySelectorAll('[data-keys]')) {
    const id = el.dataset.keys;
    const player = (p) => {
      const s = document.createElement('span');
      s.className = 'pk';
      s.append(`P${p}`, cap(keysOf(c, `P${p}.${id}`)[0]));
      return s;
    };
    el.replaceChildren(player(1), player(2));
  }
}

showButtonKeys();
watchUiLanguage(() => showButtonKeys());
window.addEventListener('storage', (e) => { if (e.key === STORAGE_KEY || e.key === null) showButtonKeys(); });
try { new BroadcastChannel(CHANNEL).addEventListener('message', (e) => { if (e.data && e.data.type === 'config') showButtonKeys(); }); } catch { /* storage event handles it */ }

if (embedded) {
  document.body.classList.add('embedded');
  $('back').hidden = true;
  $('close').hidden = false;
  $('close').addEventListener('click', () => toGame('close'));
  // Delegated listener so live language switches re-rendering data-i18n-html keep links wired.
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest && e.target.closest('a[data-to="controls"]');
    if (a) { e.preventDefault(); toGame('controls'); }
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape') { e.preventDefault(); toGame('close'); }
  });
}
