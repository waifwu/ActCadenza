// Standalone Phone Controller page (pad.html) for MELTY BLOOD Act Cadenza Ver.B.
// Pairs with a desktop game tab via QR code (#room=CODE&p=1|2) and streams 10-bit controller
// state directly over local Wi-Fi (WebRTC UDP on Cloudflare, or LAN WebSocket on serve.mjs).

import { attachTouchControls } from './lib/touch-controls.js';
import { createPadClient, cleanRoomCode } from './lib/remote-pad.js';

const $ = (id) => document.getElementById(id);

function parseHash() {
  const raw = (location.hash.replace(/^#/, '') || location.search.replace(/^\?/, ''));
  const sp = new URLSearchParams(raw);
  return {
    room: cleanRoomCode(sp.get('room') || ''),
    player: sp.get('p') === '2' ? 2 : 1,
  };
}

function setupWakeLock() {
  if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
  let lock = null;
  const acquire = async () => {
    if (document.visibilityState !== 'visible' || lock) return;
    try {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
    } catch { /* ignore */ }
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') acquire(); });
  window.addEventListener('pointerdown', acquire, { capture: true, passive: true });
  acquire();
}

const init = parseHash();
const slotBtn = $('pad-slot');
const pill = $('pad-pill');
const statusEl = $('pad-status');
const banner = $('pad-banner');
const bannerText = $('pad-banner-text');

const renderState = ({ player, state, rttMs, error }) => {
  document.body.dataset.player = String(player);
  slotBtn.textContent = `P${player}`;
  for (const b of document.querySelectorAll('[data-pad-player]')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.padPlayer) === player));
  }
  pill.dataset.state = state;
  const ms = Number.isFinite(rttMs) ? ` · ${rttMs} ms` : '';
  const labels = {
    connecting: 'Connecting…',
    p2p: `Wi-Fi P2P${ms}`,
    lan: `Wi-Fi LAN${ms}`,
    relay: `Relay${ms}`,
    disconnected: 'Reconnecting…',
    kicked: 'Disconnected',
    error: 'Offline',
  };
  statusEl.textContent = labels[state] || state;
  if (state === 'error' || state === 'kicked') {
    bannerText.textContent = error || (state === 'kicked' ? 'Disconnected by the host computer.' : 'Could not connect.');
    banner.hidden = false;
  } else {
    banner.hidden = true;
  }
};

const client = createPadClient({
  room: init.room,
  player: init.player,
  onState: renderState,
});

const touch = attachTouchControls({
  onState: (mask) => client.setMask(mask),
});

// Keep phone pad always visible in standalone controller mode even if a Bluetooth pad is paired.
if (touch.getPrefs().visibility === 'off') touch.setPrefs({ visibility: 'on' });

$('pad-pause').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  client.pulsePause();
});

$('pad-retry').addEventListener('click', () => client.reconnect());

const switchPlayer = (p) => {
  touch.releaseAll();
  client.switchPlayer(p);
  const hash = `#room=${encodeURIComponent(client.room)}&p=${p}`;
  try { history.replaceState(null, '', hash); } catch { location.hash = hash; }
};
slotBtn.addEventListener('click', () => switchPlayer(client.player === 1 ? 2 : 1));
for (const b of document.querySelectorAll('[data-pad-player]')) {
  b.addEventListener('click', () => switchPlayer(Number(b.dataset.padPlayer)));
}

// Fullscreen toggle (where supported, e.g. Android Chrome)
const fsBtn = $('pad-fs');
const rootEl = document.documentElement;
if ((rootEl.requestFullscreen || rootEl.webkitRequestFullscreen) && document.fullscreenEnabled !== false) {
  fsBtn.hidden = false;
  const syncFs = () => {
    const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
    fsBtn.textContent = on ? 'Exit' : 'Full';
  };
  fsBtn.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        if (document.exitFullscreen) await document.exitFullscreen();
        else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
      } else {
        if (rootEl.requestFullscreen) await rootEl.requestFullscreen({ navigationUI: 'hide' });
        else if (rootEl.webkitRequestFullscreen) rootEl.webkitRequestFullscreen();
      }
    } catch { /* ignore */ }
  });
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  syncFs();
}

// Controller options dialog (follows native <dialog> + closedby="any" + Safari fallback)
const dlg = $('pad-settings');
$('pad-opts-btn').addEventListener('click', () => {
  touch.releaseAll();
  dlg.showModal();
});
$('ps-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('close', () => { dlg.returnValue = ''; });
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOut = false;
  dlg.addEventListener('pointerdown', (e) => { pressedOut = outside(e); });
  dlg.addEventListener('pointerup', (e) => { if (pressedOut && outside(e)) dlg.close(); });
}

const modeBtns = [...dlg.querySelectorAll('[data-tc-mode]')];
const layoutBtns = [...dlg.querySelectorAll('[data-tc-layout]')];
const macroBtns = [...dlg.querySelectorAll('[data-tc-macros]')];
const scaleEl = $('ps-scale');
const hapEl = $('ps-haptics');
if (!touch.canVibrate) $('ps-haptics-row').hidden = true;

for (const b of modeBtns) b.addEventListener('click', () => touch.setPrefs({ mode: b.dataset.tcMode }));
for (const b of layoutBtns) b.addEventListener('click', () => touch.setPrefs({ layout: b.dataset.tcLayout }));
for (const b of macroBtns) b.addEventListener('click', () => touch.setPrefs({ macros: b.dataset.tcMacros }));
scaleEl.addEventListener('input', () => touch.setPrefs({ scale: Number(scaleEl.value) }));
hapEl.addEventListener('change', () => touch.setPrefs({ haptics: hapEl.checked }));

touch.onChange((p) => {
  for (const b of modeBtns) b.setAttribute('aria-pressed', String(b.dataset.tcMode === p.mode));
  for (const b of layoutBtns) b.setAttribute('aria-pressed', String(b.dataset.tcLayout === p.layout));
  for (const b of macroBtns) b.setAttribute('aria-pressed', String(b.dataset.tcMacros === p.macros));
  scaleEl.value = String(p.scale);
  hapEl.checked = !!p.haptics;
});

setupWakeLock();
window.mbPad = { client, touch };
