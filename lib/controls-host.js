// The game page's side of the controls (one call from play.js: attachControls).
//
// - Hands the controls configuration (lib/controls-model.js, localStorage) to the runtime as
//   text, at start and whenever the controls page changes it; the runtime takes it at the next
//   frame boundary (hle_input.c, js_controls_take).
// - Rearranges a player's controller buttons when the controls page says so: the runtime reads
//   controllers through host.getGamepads, which then returns that player's controller as a copy
//   with other buttons (padRemapper, lib/controls-model.js). Nothing is changed in the game.
// - Adds a "Controls" button that opens the controls page over the game in a native modal
//   <dialog>; game input is suspended while any overlay page is open. The music page also pauses
//   the game (host.pause, lib/pause.js), and on a phone every page does.
// - Test aid: a run configuration's `pads` timeline replaces the Gamepad API.

import { CHANNEL, STORAGE_KEY, load, padRemapper, pageRuntimeText } from './controls-model.js';
import { addressLanguage, addressWithoutLanguage } from './settings-store.js';
import { touchRuntimeText } from './touch-controls.js';
import { remoteRuntimeText } from './remote-pad.js';
import { t } from './i18n.js';

export function attachControls(host, { unattended, runCfg = {} }) {
  // Configuration text for the runtime; Esc pauses instead of quitting the game (PAGE_PAUSE).
  // In phone layout or when remote QR phone pads are active, append their dedicated keys.
  const touchLayout = () => document.body.classList.contains('mobile');
  // Rearranged controller buttons belong to the stored configuration, so they apply only where
  // that configuration is the runtime's: not in an unattended run, nor under a run's own text.
  const remap = !unattended && typeof runCfg.controls !== 'string' ? padRemapper() : null;
  const push = () => {
    try {
      const c = load();
      const extra = host.remotePadActive ? remoteRuntimeText(c) : (touchLayout() ? touchRuntimeText(c) : '');
      host.controlsText = pageRuntimeText(c) + extra;
      if (remap) remap.configure(c); // with the text: the runtime takes both at its next frame
    } catch (e) { console.warn('[controls]', e); }
  };
  host.refreshControls = push;
  if (typeof runCfg.controls === 'string') host.controlsText = runCfg.controls;
  else if (!unattended) push();
  if (!unattended) {
    window.addEventListener('storage', (e) => { if (e.key === STORAGE_KEY) push(); });
    if (typeof runCfg.controls !== 'string' && typeof MutationObserver === 'function') {
      let wasTouch = touchLayout();
      new MutationObserver(() => {
        if (touchLayout() !== wasTouch) { wasTouch = !wasTouch; push(); }
      }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }
  }

  // Injected gamepad states (tests): state stamped F is latched for frame F.
  if (Array.isArray(runCfg.pads)) {
    const timeline = runCfg.pads.slice().sort((a, b) => a.frame - b.frame);
    host.getGamepads = () => {
      const now = (host.frames | 0) + 1;
      let cur = [];
      for (const t of timeline) { if (t.frame <= now) cur = t.pads || []; else break; }
      return cur.map((p, i) => p && {
        id: p.id || `injected pad ${i}`, index: i, connected: p.connected !== false, mapping: p.mapping ?? 'standard',
        buttons: (p.buttons || []).map((v) => (typeof v === 'number' ? { value: v, pressed: v > 0.5 } : v)),
        axes: p.axes || [],
      });
    };
  }

  // The runtime's source of controllers. With `remap`, every read goes through it, so that it
  // sees the lists the runtime sees (an empty one while game input is suspended) and keeps each
  // player's controller as the runtime does.
  const realGamepads = host.getGamepads; // a run's injected states, or none: the Gamepad API
  const NO_PADS = Object.freeze([]);
  let suspended = false;
  if (remap) {
    host.getGamepads = () => {
      let list = NO_PADS;
      if (!suspended) {
        try {
          list = (typeof realGamepads === 'function' ? realGamepads() : navigator.getGamepads && navigator.getGamepads()) || NO_PADS;
        } catch { list = NO_PADS; }
      }
      return remap.read(list);
    };
  }

  // Modal <dialog> overlays for Controls, Settings, Guide, and Music.
  let overlay = null;
  const suspend = (on) => {
    suspended = on;
    if (!remap) host.getGamepads = on ? () => [] : realGamepads;
    if (on) window.dispatchEvent(new Event('blur'));
  };
  const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const closeOverlay = (dlg, instant = false) => {
    if (!dlg || !dlg.open) return;
    if (instant || reduceMotion()) { dlg.close(); return; }
    if (dlg.classList.contains('closing')) return;
    dlg.classList.add('closing');
    setTimeout(() => { if (dlg.open) dlg.close(); }, 165);
  };
  const outsideDialog = (e, dlg) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  const openPage = (page) => {
    if (overlay) {
      if (overlay.dataset.page === page && !overlay.classList.contains('closing')) return;
      closeOverlay(overlay, true);
    }
    const title = t(`overlay.${page === 'settings' || page === 'guide' || page === 'music' ? page : 'controls'}`);
    const dlg = document.createElement('dialog');
    dlg.className = `page-overlay ${page}-overlay`;
    dlg.dataset.page = page;
    dlg.setAttribute('aria-label', title);
    dlg.setAttribute('closedby', 'any');
    const phoneOverlay = document.body.classList.contains('mobile') || window.innerWidth <= 720 || window.innerHeight <= 520;
    dlg.style.cssText = phoneOverlay
      ? 'padding:0;border:0;margin:0;max-width:none;max-height:none;width:100vw;height:100dvh;background:#070d1c;overflow:hidden'
      : 'padding:0;border:0;max-width:none;width:min(980px,96vw);height:min(760px,92vh);background:transparent;overflow:visible';
    const frame = document.createElement('iframe');
    const touch = document.body.classList.contains('mobile') ? 1 : 0;
    // a ?lang= in the game's address is the language this game runs in: forward it to every embedded page
    const lang = addressLanguage(location.search);
    frame.src = new URL(`../${page}.html?embedded=1&touch=${touch}${lang ? `&lang=${lang}` : ''}`, import.meta.url).href;
    frame.title = title;
    frame.style.cssText = phoneOverlay
      ? 'display:block;width:100%;height:100%;border:0;border-radius:0;background:#070d1c'
      : 'display:block;width:100%;height:100%;border:0;border-radius:8px;background:#070d1c';
    dlg.append(frame);
    document.body.append(dlg);
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeOverlay(dlg);
    });
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      dlg.addEventListener('pointerdown', (e) => { pressedOutside = outsideDialog(e, dlg); });
      dlg.addEventListener('pointerup', (e) => { if (pressedOutside && outsideDialog(e, dlg)) closeOverlay(dlg); });
    }
    const pauses = host.pause && (page === 'music' || document.body.classList.contains('mobile'));
    if (pauses) host.pause.hold();
    dlg.addEventListener('close', () => {
      dlg.remove();
      if (pauses) host.pause.release();
      if (overlay !== dlg) return;
      overlay = null;
      suspend(false);
      $canvas()?.focus();
    });
    overlay = dlg;
    suspend(true);
    dlg.showModal();
    frame.addEventListener('load', () => frame.contentWindow.focus());
  };
  const open = () => openPage('controls');
  const openSettings = () => openPage('settings');
  const openGuide = () => openPage('guide');
  const openMusic = () => openPage('music');

  window.addEventListener('message', (e) => {
    const m = e.data || {};
    if (e.origin !== location.origin || m.type !== 'mbac-page' || !overlay) return;
    const frame = overlay.querySelector('iframe');
    if (!frame || e.source !== frame.contentWindow) return;
    if (m.action === 'close') closeOverlay(overlay);
    else if (m.action === 'controls') open();
    else if (m.action === 'restart') {
      // Settings saved (or reset, or imported) the game text's language with the rest: restart
      // without the address's ?lang=, which would win over it
      host.restarting = true;
      const plain = addressWithoutLanguage(location.href);
      if (plain) location.replace(plain); else location.reload();
    }
  });
  const $canvas = () => document.getElementById('canvas');
  if (!unattended) {
    const bar = document.getElementById('actions') || document.getElementById('bar');
    if (bar) {
      const b = document.createElement('button');
      b.type = 'button';
      b.id = 'controls-button';
      b.dataset.i18n = 'play.controls';
      b.dataset.i18nTitle = 'play.controlsTitle';
      b.textContent = t('play.controls');
      b.title = t('play.controlsTitle');
      b.addEventListener('click', open);
      bar.insertBefore(b, bar.querySelector(':scope > #sound'));
    }
  }

  let bc = null;
  try { bc = new BroadcastChannel(CHANNEL); } catch { bc = null; }
  if (bc && !unattended) {
    bc.onmessage = (ev) => {
      const m = ev.data || {};
      if (m.type === 'ping') bc.postMessage({ type: 'running', reply: m.id });
      else if (m.type === 'config') push();
      else if (m.type === 'close' && overlay && overlay.dataset.page === 'controls') closeOverlay(overlay);
    };
  }

  return { open, openSettings, openGuide, openMusic };
}
