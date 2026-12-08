// The game page for MELTY BLOOD Act Cadenza Ver.B:
// mounts the bundled files (HTTP Range or chunked static-site pieces + OPFS user area),
// loads the WASM build (JSPI or Asyncify), and runs the game.
//
// URL parameters:
//   mode=jspi|asyncify   which build to load (default: jspi when supported)
//   build=NAME           load build/NAME.mjs instead
//   scale=N|fit          canvas size: N x 640x480, or fit the window (default fit)
//   scaling=sharp|pixels|smooth|upscale  picture scaling filter (default upscale)
//   run=URL              same-origin run configuration JSON for unattended runs
//   sound=0|1            sound off or on
//   mute=1               sound runs muted (gain 0)
//   audioLatency=MS      audio playout lag behind mix (default 25; 40 on touch)
//   movie=skip|end|play  opening movie control (maps to MBR_MOVIE)
//   lowlatency=1|0       a canvas shown without the page's compositing (Settings: Low latency)
//   lang=en|ja           the game's own text (Settings: Game text; lib/language.js). Without it and
//                        without a saved choice: Japanese where the browser's first language is
//   touch=1|0            force phone/touch or desktop layout
//   prefetch=0|1|rules   prefetch control
//   traceReads=1         record game archive reads into window.mbrReadTrace

import { mountGameFs } from './lib/vfs.js';
import { pageSettings, holdGameLock } from './lib/settings-store.js';
import { applyI18n, getUiLanguage, t, watchUiLanguage } from './lib/i18n.js';
import { hasJspi, installJspi, instantiateBuild } from './lib/jspi.js';
import { runPrefetch } from './lib/prefetch.js';
import { createLoadingScreen } from './lib/loading-screen.js';
import { createAudioOutput } from './lib/audio.js';
import { attachControls } from './lib/controls-host.js';
import { createPause } from './lib/pause.js';
import { setupFullscreen, fullscreenAvailable } from './lib/fullscreen.js';
import { attachTouchControls, attachZoomGuard, isPhoneLike } from './lib/touch-controls.js';
import { createPadHost } from './lib/remote-pad.js';
import { qrSvg } from './lib/qr.js';
import { parseAppCfg } from './lib/appcfg.js';
import {
  load as loadControls, current as currentControls, keysOf, keyLabel, DIK, PAGE_PAUSE,
  CHANNEL as CONTROLS_CHANNEL, STORAGE_KEY as CONTROLS_KEY,
} from './lib/controls-model.js';

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);
const prefs = pageSettings(params);
applyI18n(document, prefs.language);

export const GUEST_DIR = 'C:\\Games\\MBACPC_EN';
const EXE_NAME = 'mbacPC.exe';
const MOUNTS = [{ path: GUEST_DIR, dir: 'MBAC', userDirs: ['Replay'] }];

// The bundled comap.dat was registered for user[0]='c', comp[0]='H' (with CPU+OS 0x96c0,
// already matched by runtime hle_cpuid + GetVersionExA). Passing these defaults lets the
// unmodified game files boot past registration for every visitor.
const DEFAULT_USER_NAME = 'c';
const DEFAULT_COMPUTER_NAME = 'H';

function show(kind, html) {
  const m = $('message');
  m.className = `banner ${kind}`;
  delete m.dataset.about;
  m.innerHTML = html;
  m.hidden = false;
}
// The status line. `text` is a string, or a function for text that follows the page's language:
// the last status is kept, and paintStatus() shows it again after a change of language, which
// puts the fixed text of the page (and so these elements' "Loading…") back first.
let statusNow = null;
function status(text, kind = null) {
  statusNow = { text, kind };
  paintStatus(true);
}
function paintStatus(log = false) {
  if (!statusNow) return;
  const { kind } = statusNow;
  const text = typeof statusNow.text === 'function' ? statusNow.text() : statusNow.text;
  const el = $('status');
  el.textContent = text;
  const info = $('info'), lbl = $('status-lbl');
  const isFps = kind === 'live' || /\bfps\b/.test(text);
  const state = kind || (isFps ? 'live' : /error/i.test(text) ? 'err' : /^(Stopped|Game closed)/.test(text) ? 'stop' : 'load');
  el.dataset.state = state;
  el.classList.toggle('idle', !isFps);
  if (lbl) lbl.textContent = isFps ? t('play.frameRate') : t('play.status');
  if (info) info.dataset.state = state;
  const mobFps = $('mob-fps'), mobSt = $('mob-status'), mdSt = $('md-status');
  if (mobFps) mobFps.dataset.state = state;
  if (mobSt) {
    const m = isFps && /^(\S+)( fps)$/.exec(text);
    if (m) {
      const unit = document.createElement('span');
      unit.className = 'mhud-unit';
      unit.textContent = m[2];
      mobSt.replaceChildren(m[1], unit);
    } else mobSt.textContent = text;
  }
  if (mdSt) mdSt.textContent = text;
  if (log) console.log(`[play] ${text}`);
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ------------------------------------------------------------ saves that are not being kept
const STORAGE_NOTICE_KEYS = {
  unavailable: 'play.storageUnavailable',
  'flush-failed': 'play.storageFlushFailed',
};

// Notices above the game that the player can dismiss, each about one thing ('storage',
// 'language'). One is shown at a time, in the order they came up, and the next shows when the
// one in front is dismissed or no longer holds: a second notice does not wipe out the first.
// An error message (show('error', ...)) is never replaced by one.
const notices = (() => {
  const waiting = new Map(); // about -> textOrFn
  const paint = () => {
    const m = $('message');
    if (!m.hidden && m.classList.contains('error')) return;
    const front = waiting.entries().next().value;
    if (!front) {
      if (m.dataset.about) { delete m.dataset.about; m.hidden = true; m.replaceChildren(); }
      return;
    }
    const [about, raw] = front;
    const text = typeof raw === 'function' ? raw() : raw;
    const dismiss = document.createElement('button');
    dismiss.type = 'button';
    dismiss.className = 'secondary';
    dismiss.textContent = t('common.dismiss');
    dismiss.addEventListener('click', () => { drop(about); $('canvas').focus({ preventScroll: true }); });
    m.className = 'banner warn';
    m.dataset.about = about;
    m.replaceChildren(text, ' ', dismiss);
    m.hidden = false;
  };
  const drop = (about) => { if (waiting.delete(about)) paint(); };
  return { raise(about, text) { waiting.set(about, text); paint(); }, drop, refresh: paint, get waiting() { return [...waiting.keys()]; } };
})();

// A failed write names the browser's error on the page (lib/vfs.js: "flush failed: name: message"),
// so that a player can report it; only a quota error blames the device's free space.
function storageNotices() {
  let failing = false;
  return (kind, detail) => {
    if (kind === 'flush-ok') { failing = false; notices.drop('storage'); return; }
    console.warn(`[play] storage: ${detail}`);
    if (kind === 'flush-failed') {
      if (failing) return;
      failing = true;
      const error = String(detail || '').replace(/^flush failed: /, '');
      const key = /QuotaExceededError/.test(error) ? 'play.storageFull' : STORAGE_NOTICE_KEYS[kind];
      notices.raise('storage', () => t(key, { error }));
      return;
    }
    if (STORAGE_NOTICE_KEYS[kind]) notices.raise('storage', () => t(STORAGE_NOTICE_KEYS[kind]));
  };
}

function keepStorage() {
  const sm = navigator.storage;
  if (!sm || typeof sm.persist !== 'function') return;
  const ask = () => {
    window.removeEventListener('pointerdown', ask, true);
    window.removeEventListener('keydown', ask, true);
    Promise.resolve()
      .then(() => (typeof sm.persisted === 'function' ? sm.persisted() : false))
      .then((kept) => kept || sm.persist())
      .then((kept) => console.log(`[play] persistent storage: ${kept ? 'granted' : 'not granted'}`))
      .catch(() => {});
  };
  window.addEventListener('pointerdown', ask, true);
  window.addEventListener('keydown', ask, true);
}

// ------------------------------------------------------------ the keys in the side strips
const KEY_ROWS = [
  [['UP', '↑'], ['DOWN', '↓'], ['LEFT', '←'], ['RIGHT', '→']],
  [['A', 'A', 'play.roleWeak'], ['B', 'B', 'play.roleMid'], ['C', 'C', 'play.roleStrong'], ['D', 'D', 'play.roleShield']],
  [['Q', 'Q', 'play.roleQuick'], ['D2', 'A+D', 'play.roleThrow']],
];
const DIR_ARIA = { UP: 'common.dirUp', DOWN: 'common.dirDown', LEFT: 'common.dirLeft', RIGHT: 'common.dirRight' };
const ARROW_ARIA = { ArrowUp: 'common.arrowUp', ArrowDown: 'common.arrowDown', ArrowLeft: 'common.arrowLeft', ArrowRight: 'common.arrowRight' };
const SHORT_KEY = {
  Space: 'Spc', Enter: 'Ent', NumpadEnter: 'NEnt', Backspace: 'BkSp', Escape: 'Esc', PageUp: 'PgUp',
  PageDown: 'PgDn', Insert: 'Ins', Delete: 'Del', ShiftLeft: 'L⇧', ShiftRight: 'R⇧', ControlLeft: 'LCtl',
  ControlRight: 'RCtl', AltLeft: 'LAlt', AltRight: 'RAlt', Backquote: '`', Home: 'Home', End: 'End',
};

const SVG_NS = 'http://www.w3.org/2000/svg';
const DIR_DEG = { UP: -90, DOWN: 90, LEFT: 180, RIGHT: 0, ArrowUp: -90, ArrowDown: 90, ArrowLeft: 180, ArrowRight: 0 };

function makeArrow(deg) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('class', 'mb-arr');
  s.setAttribute('aria-hidden', 'true');
  if (deg) s.style.setProperty('--r', `${deg}deg`);
  const u = document.createElementNS(SVG_NS, 'use');
  u.setAttribute('href', '#mb-arr');
  s.append(u);
  return s;
}

function makeButton(letter) {
  const b = document.createElement('span');
  b.className = `mb-btn ${letter.toLowerCase()}`;
  b.textContent = letter;
  return b;
}

function makeActionLabel(id, fallback) {
  const l = document.createElement('span');
  l.className = 'lbl';
  if (Object.hasOwn(DIR_DEG, id)) {
    l.setAttribute('aria-label', DIR_ARIA[id] ? t(DIR_ARIA[id]) : id.toLowerCase());
    l.append(makeArrow(DIR_DEG[id]));
  } else if (/^[ABCDQ]$/.test(id)) {
    l.append(makeButton(id));
  } else if (id === 'D2') {
    const plus = document.createElement('span');
    plus.className = 'mb-plus';
    plus.textContent = '+';
    const combo = document.createElement('span');
    combo.className = 'mb-combo';
    combo.append(makeButton('A'), plus, makeButton('D'));
    l.append(combo);
  } else {
    l.textContent = fallback;
  }
  return l;
}

function keycap(code) {
  const k = document.createElement('kbd');
  if (!code) { k.textContent = '—'; k.title = t('common.noKey'); k.className = 'none'; return k; }
  if (Object.hasOwn(DIR_DEG, code)) {
    k.title = keyLabel(code);
    k.setAttribute('aria-label', ARROW_ARIA[code] ? t(ARROW_ARIA[code]) : `${code.replace('Arrow', '')} arrow`);
    k.append(makeArrow(DIR_DEG[code]));
    return k;
  }
  k.textContent = SHORT_KEY[code] || keyLabel(code).replace(/^Num /, 'Num');
  k.title = keyLabel(code);
  if (k.textContent.length > 2) k.className = 'wide';
  return k;
}

function showKeys() {
  let c;
  try { c = loadControls(); } catch (e) { console.warn('[play] controls', e); return; }
  const keys = (p, id) => keysOf(c, `P${p}.${id}`);
  for (const body of document.querySelectorAll('.keys-body[data-player]')) {
    const p = body.dataset.player;
    body.replaceChildren(...KEY_ROWS.map((row) => {
      const grid = document.createElement('div');
      grid.className = row.length === 2 ? 'keygrid two' : 'keygrid';
      for (const [id, label] of row) grid.append(makeActionLabel(id, label));
      for (const [id] of row) {
        const cell = document.createElement('span');
        cell.className = 'cap';
        const ks = keys(p, id);
        if (!ks.length) cell.append(keycap(null)); else for (const k of ks.slice(0, 2)) cell.append(keycap(k));
        grid.append(cell);
      }
      if (row.some((r) => r[2])) {
        for (const [, , roleKey] of row) {
          const r = document.createElement('span');
          r.className = 'role';
          r.textContent = roleKey ? t(roleKey) : '';
          grid.append(r);
        }
      }
      return grid;
    }));
  }
  const note = document.querySelector('.keys .note');
  if (note) {
    const rows = [
      [keys(1, 'A')[0], t('play.confirm'), false],
      [keys(1, 'B')[0], t('play.goBack'), false],
      [keysOf(c, 'PAUSE')[0], t('common.pause'), true],
    ];
    note.replaceChildren();
    for (const [code, what, isPause] of rows) {
      if (!code) continue;
      const s = document.createElement('span');
      s.textContent = what;
      if (isPause) {
        s.id = 'pause-what';
        if (document.body.classList.contains('page-paused')) s.textContent = t('common.resume');
      }
      note.append(keycap(code), s);
    }
    if (prefs.mouse) {
      const all = document.createElement('span');
      all.className = 'all';
      all.textContent = t('play.mouseNote');
      note.append(all);
    }
  }
}

function watchKeys() {
  showKeys();
  window.addEventListener('storage', (e) => { if (e.key === CONTROLS_KEY || e.key === null) showKeys(); });
  try {
    const bc = new BroadcastChannel(CONTROLS_CHANNEL);
    bc.addEventListener('message', (e) => { if (e.data && e.data.type === 'config') showKeys(); });
  } catch { /* storage event still redraws them */ }
}

// ------------------------------------------------------------ the Basics panel, when it fits
function fitBasics() {
  const b = document.querySelector('.basics');
  if (!b) return;
  b.classList.remove('off');
  if (document.body.classList.contains('mobile')) return;
  const box = b.parentElement;
  const shown = [...box.children].filter((el) => getComputedStyle(el).display !== 'none');
  const gap = parseFloat(getComputedStyle(box).rowGap) || 0;
  const strip = getComputedStyle(box.parentElement);
  const need = shown.reduce((sum, el) => sum + el.offsetHeight, 0) + gap * (shown.length - 1)
    + parseFloat(strip.paddingTop) + parseFloat(strip.paddingBottom);
  b.classList.toggle('off', need > window.innerHeight);
}

function watchBasics() {
  fitBasics();
  window.addEventListener('resize', fitBasics);
  const b = document.querySelector('.basics');
  if (!b || typeof ResizeObserver !== 'function') return;
  let pending = 0;
  const ro = new ResizeObserver(() => {
    if (!pending) pending = requestAnimationFrame(() => { pending = 0; fitBasics(); });
  });
  for (const el of b.parentElement.children) if (el !== b) ro.observe(el);
}

// ------------------------------------------------------------ canvas size
const SIDE_MIN = 190;
function viewportSize() {
  const vv = window.visualViewport;
  return {
    w: Math.round(vv ? vv.width : window.innerWidth),
    h: Math.round(vv ? vv.height : window.innerHeight),
  };
}
function safeInsets() {
  const probe = $('safe-probe');
  if (!probe) return { top: 0, right: 0, bottom: 0, left: 0 };
  const cs = getComputedStyle(probe);
  return {
    top: parseFloat(cs.paddingTop) || 0,
    right: parseFloat(cs.paddingRight) || 0,
    bottom: parseFloat(cs.paddingBottom) || 0,
    left: parseFloat(cs.paddingLeft) || 0,
  };
}
function layoutCanvas() {
  const canvas = $('canvas');
  const scale = prefs.scale;
  const { w: vw, h: vh } = viewportSize();
  const mobile = isPhoneLike(vw, vh, params);
  document.body.classList.toggle('mobile', mobile);
  if (mobile) {
    const landscape = vw >= vh;
    const safe = safeInsets();
    document.body.classList.toggle('mobile-landscape', landscape);
    document.body.classList.toggle('mobile-portrait', !landscape);
    let w;
    if (landscape) {
      const availH = Math.max(200, vh - Math.round(safe.bottom * 0.75));
      const availW = Math.max(240, vw - safe.left - safe.right);
      w = Math.max(240, Math.floor(Math.min(availW, availH * 4 / 3)));
      const vmin = Math.min(vw, vh);
      const rawGutter = Math.max(0, (vw - w) / 2);
      const padL = Math.max(8, safe.left);
      const padR = Math.max(8, safe.right);
      const gutterL = Math.max(0, Math.floor(rawGutter - padL - 6));
      const gutterR = Math.max(0, Math.floor(rawGutter - padR - 6));
      const dpadPx = Math.min(146, Math.max(120, vmin * 0.34));
      const tl = $('touch-layer');
      const tcLayout = (tl && tl.dataset.layout) || 'arc';
      const hasSpark = ((tl && tl.dataset.macros) || 'all') === 'all';
      const hasShoulders = ((tl && tl.dataset.shoulders) || 'off') === 'on';
      const btnPx = tcLayout === 'arc'
        ? Math.min(58, Math.max(48, vmin * 0.134))
        : Math.min(52, Math.max(44, vmin * 0.118));
      const clusterPx = tcLayout === 'arc'
        ? Math.max(134, Math.ceil(btnPx * 2 + 22))
        : Math.ceil(btnPx * 3 + 14);
      const clusterH = tcLayout === 'arc'
        ? Math.ceil(btnPx * 3 + 32 + (hasSpark ? 50 : 0))
        : Math.ceil(btnPx * 2 + 24 + (hasSpark ? 50 : 0));
      const availClusterH = Math.max(120, vh - (hasShoulders ? 102 : 54) - Math.max(10, safe.bottom));
      const fitRH = availClusterH / clusterH;
      const FIT_MIN = 0.75;
      const fitL = gutterL / dpadPx, fitR = Math.min(gutterR / clusterPx, fitRH);
      const over = Math.min(fitL, gutterR / clusterPx) < FIT_MIN;
      const overScale = Math.min(1, Math.max(0.88, vh / 360));
      const maxL = over ? overScale : fitL;
      const maxR = over ? Math.min(overScale, fitRH) : fitR;
      const reach = over ? Math.max(dpadPx * overScale + padL, clusterPx * overScale + padR) - rawGutter : 0;
      const dim = Math.min(1, Math.max(0.68, 1 - reach / 150));
      const zoneL = Math.max(84, gutterL, over ? Math.ceil(dpadPx * overScale) : 0);
      const zoneR = Math.max(84, gutterR, over ? Math.ceil(clusterPx * overScale) : 0);
      const rootStyle = document.documentElement.style;
      rootStyle.setProperty('--gutter-l', `${zoneL}px`);
      rootStyle.setProperty('--gutter-r', `${zoneR}px`);
      rootStyle.setProperty('--tc-max-l', maxL.toFixed(3));
      rootStyle.setProperty('--tc-max-r', maxR.toFixed(3));
      rootStyle.setProperty('--tc-dim', dim.toFixed(3));
      const hudL = Math.max(56, Math.floor(rawGutter - padL - 3)), hudR = Math.max(56, Math.floor(rawGutter - padR - 3));
      rootStyle.setProperty('--hud-max-l', `${hudL}px`);
      rootStyle.setProperty('--hud-max-r', `${hudR}px`);
      document.body.classList.toggle('mobile-hud-narrow', Math.min(hudL, hudR) < 90);
      document.body.classList.toggle('mobile-tight-gutter', Math.min(gutterL, gutterR) < 146);
    } else {
      document.documentElement.style.removeProperty('--tc-dim');
      document.body.classList.remove('mobile-tight-gutter', 'mobile-hud-narrow');
      const hud = $('mobile-hud');
      const hudH = hud ? hud.offsetHeight : 44;
      const hint = $('mobile-rotate-hint');
      const hintH = hint && !hint.hidden ? hint.offsetHeight : 0;
      const deckMin = Math.min(240, Math.round(vh * 0.34));
      const availH = Math.max(180, vh - hudH - hintH - deckMin);
      w = Math.max(240, Math.floor(Math.min(vw, availH * 4 / 3)));
    }
    canvas.style.width = `${w}px`;
    canvas.style.height = `${Math.round(w * 3 / 4)}px`;
    canvas.style.imageRendering = prefs.scaling === 'smooth' ? 'auto' : 'pixelated';
    return;
  }
  document.body.classList.remove('mobile-landscape', 'mobile-portrait', 'mobile-tight-gutter', 'mobile-hud-narrow');
  const winW = window.innerWidth - 16, winH = window.innerHeight - 24;
  const fit = (availW, availH) => Math.min(availW, availH * 4 / 3);
  const side = Math.max(144, Math.min(SIDE_MIN, Math.floor(winW * 0.24)));
  let w;
  if (scale === 'fit') {
    const msg = $('message'), msgH = msg.hidden ? 0 : msg.offsetHeight + 12;
    w = Math.max(240, Math.floor(fit(Math.max(240, winW - 2 * side), Math.max(180, winH - msgH))));
  } else {
    w = 640 * Math.max(1, Number(scale) || 1);
  }
  canvas.style.width = `${w}px`;
  canvas.style.height = `${Math.round(w * 3 / 4)}px`;
  canvas.style.imageRendering = prefs.scaling === 'smooth' ? 'auto' : 'pixelated';
}

// ------------------------------------------------------------ latency readout
function createLatencyMeter() {
  const waiting = [];
  const latched = [];
  const samples = [];
  const sound = { quanta: 0, lagSum: 0, ms: null };
  return {
    key(e) {
      if (!e.isTrusted || e.repeat || e.metaKey || DIK[e.code] === undefined) return;
      waiting.push(e.timeStamp);
    },
    touch(timeStamp) {
      if (Number.isFinite(timeStamp)) waiting.push(timeStamp);
    },
    frame(presented, t, shown = t) {
      if (presented) {
        for (const k of latched) {
          if (t - k > 500) continue;
          samples.push(Math.max(0, shown - k));
          if (samples.length > 8) samples.shift();
        }
      }
      latched.length = 0;
      for (const k of waiting) if (t - k < 500) latched.push(k);
      waiting.length = 0;
    },
    inputMs() { return samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : null; },
    soundMs(audio) {
      const s = audio && audio.stats, ctx = audio && audio.ctx;
      if (!s || !ctx || audio.state !== 'on') return null;
      if (s.quanta > sound.quanta) {
        const lag = Math.max(0, (s.lagSum - sound.lagSum) / (s.quanta - sound.quanta));
        sound.ms = (lag + (ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000;
      }
      sound.quanta = s.quanta;
      sound.lagSum = s.lagSum;
      return sound.ms;
    },
  };
}

function showLatency(meter, audio) {
  const input = meter.inputMs(), sound = meter.soundMs(audio);
  const inEl = $('lat-input'), sndEl = $('lat-sound');
  const inTxt = input === null ? t('play.pressAKey') : `${Math.round(input)} ms`;
  const sndTxt = sound !== null ? `${Math.round(sound)} ms` : audio && audio.state === 'on' ? '…' : t('common.offLower');
  inEl.textContent = inTxt;
  inEl.classList.toggle('idle', input === null);
  sndEl.textContent = sndTxt;
  sndEl.classList.toggle('idle', sound === null);
  const mdIn = $('md-lat-input'), mdSnd = $('md-lat-sound');
  if (mdIn) mdIn.textContent = input === null ? '—' : `${Math.round(input)} ms`;
  if (mdSnd) mdSnd.textContent = sndTxt;
}

// ------------------------------------------------------------ optional mouse controls for menus
const MOUSE_BUTTONS = { 0: 'A', 2: 'B', 1: 'C' };

function attachMouse(canvas) {
  const keyOf = (action) => { try { return keysOf(currentControls(), `P1.${action}`)[0] || null; } catch { return null; } };
  const send = (code, down) => {
    if (code) window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true }));
  };

  const held = new Map();
  let lastTouchAt = -1e9;
  const markTouch = () => { lastTouchAt = performance.now(); };
  window.addEventListener('touchstart', markTouch, { passive: true, capture: true });
  window.addEventListener('touchend', markTouch, { passive: true, capture: true });
  const isTouchMouse = (e) => (e.sourceCapabilities && e.sourceCapabilities.firesTouchEvents) || performance.now() - lastTouchAt < 800;
  const release = (button) => {
    const code = held.get(button);
    if (!code) return;
    held.delete(button);
    send(code, false);
  };
  canvas.addEventListener('mousedown', (e) => {
    if (isTouchMouse(e)) return;
    const action = MOUSE_BUTTONS[e.button];
    if (!action) return;
    e.preventDefault();
    if (document.activeElement !== canvas) { canvas.focus(); return; }
    const code = keyOf(action);
    if (!code || held.has(e.button)) return;
    held.set(e.button, code);
    send(code, true);
  });
  window.addEventListener('mouseup', (e) => { if (!isTouchMouse(e)) release(e.button); });
  window.addEventListener('blur', () => { for (const b of [...held.keys()]) release(b); });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  const queue = [];
  const acc = { x: 0, y: 0 };
  let busy = false;
  const pump = () => {
    if (busy || !queue.length) return;
    busy = true;
    const code = keyOf(queue.shift());
    send(code, true);
    setTimeout(() => { send(code, false); setTimeout(() => { busy = false; pump(); }, 60); }, 60);
  };
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (document.activeElement !== canvas) canvas.focus();
    const notch = e.deltaMode !== 0 || (e.wheelDeltaY && e.wheelDeltaY % 120 === 0) || (e.wheelDeltaX && e.wheelDeltaX % 120 === 0);
    for (const [axis, d, back, fwd] of [['y', e.deltaY, 'UP', 'DOWN'], ['x', e.deltaX, 'LEFT', 'RIGHT']]) {
      if (!d) continue;
      const dir = d > 0 ? fwd : back;
      if (notch) { if (queue.length < 2) queue.push(dir); continue; }
      if (Math.sign(d) !== Math.sign(acc[axis])) acc[axis] = 0;
      acc[axis] += d;
      while (Math.abs(acc[axis]) >= 60) {
        acc[axis] -= Math.sign(acc[axis]) * 60;
        if (queue.length < 2) queue.push(dir);
      }
    }
    pump();
  }, { passive: false });
}

// ------------------------------------------------------------ Backspace goes back, Enter confirms
// Note: Act Cadenza's host_web.c maps Enter/NumpadEnter to DIK_F5 (0x3F) as a Pause stand-in, so
// stopping propagation here ensures Enter/NumpadEnter cleanly act as P1.A (Confirm) when unbound
// while leaving Alt+Enter free for fullscreen and letting explicit user bindings pass through.
const EXTRA_KEYS = { Backspace: 'P1.B', Enter: 'P1.A', NumpadEnter: 'P1.A' };

function extraKeyPresses(c, code) {
  if (Object.values(c.keys).some((ks) => Array.isArray(ks) && ks.includes(code))) return null;
  const k = keysOf(c, EXTRA_KEYS[code])[0];
  return k && k !== code ? k : null;
}

function attachExtraKeys() {
  const held = new Map();
  const send = (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true }));
  const release = (code) => { const k = held.get(code); if (k) { held.delete(code); send(k, false); return true; } return false; };
  window.addEventListener('keydown', (e) => {
    if (!Object.hasOwn(EXTRA_KEYS, e.code) || !e.isTrusted || e.ctrlKey || e.altKey || e.metaKey) return;
    if (document.querySelector('dialog[open]') || document.body.classList.contains('ended')) return;
    let c;
    try { c = currentControls(); } catch { return; }
    const k = extraKeyPresses(c, e.code);
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat || held.has(e.code)) return;
    held.set(e.code, k);
    send(k, true);
  }, true);
  window.addEventListener('keyup', (e) => {
    if (!e.isTrusted) return;
    if (release(e.code)) e.stopPropagation();
  }, true);
  window.addEventListener('blur', () => { for (const code of [...held.keys()]) release(code); });
}

// ------------------------------------------------------------ prefetch & stage music look-ahead
async function loadPrefetchList() {
  const r = await fetch(new URL('./data/prefetch.json', import.meta.url), { cache: 'no-cache' });
  if (!r.ok) return null;
  return r.json();
}

async function prefetchNextScreens(fs, host, list) {
  if (!fs.cache || !list || !Array.isArray(list.entries) || !list.entries.length) return null;
  const phone = document.body.classList.contains('mobile');
  return runPrefetch(fs, list.entries.filter((e) => !(e.desktop && phone)), { mounts: MOUNTS, isBusy: () => host.readsPending > 0 });
}

// A battle load reads the stage's data from 05.p in one read of several MiB, and the stage's
// music from 10.p (the whole track in one read) some 480 frames later, as the round begins: the
// game stops for that read. What followed a stage's data last time is fetched as soon as the
// stage's data is read again.
const STAGE_FILE = 'mbac/05.p';
const STAGE_MIN = 1 << 20;
const MUSIC_FILES = ['mbac/10.p'];
const MUSIC_AFTER_FRAMES = 60; // the loading jingle is read in the load's own frames
const STAGE_MUSIC_KEY = 'mbac.stageMusic.v1';

function musicAhead(fs, host, list) {
  if (!fs.cache) return;
  const rules = (list && list.rules) || [];
  const known = { ...((list && list.stageMusic) || {}) };
  try { Object.assign(known, JSON.parse(localStorage.getItem(STAGE_MUSIC_KEY) || '{}')); } catch { /* none kept */ }
  const ahead = (file, offset, length) => {
    const slash = file.indexOf('/');
    const mount = MOUNTS.find((m) => m.dir.toLowerCase() === file.slice(0, slash).toLowerCase());
    const path = mount && `${mount.path}\\${file.slice(slash + 1)}`;
    if (path && fs.exists(path)) { host.musicAhead++; fs.prefetch(path, offset, length).catch(() => {}); }
  };
  let stage = null, stageFrame = 0, stageAt = -1e9;
  host.musicAhead = 0;
  host.onGameRead = (file, position, n) => {
    for (const r of rules) {
      if (r.after.file === file && r.after.offset === position) for (const [o, l] of r.then.ranges) ahead(r.then.file, o, l);
    }
    const now = performance.now();
    if (file === STAGE_FILE && n >= STAGE_MIN) {
      stage = `${file}@${position}`;
      stageFrame = host.frames | 0;
      stageAt = now;
      const m = known[stage];
      if (m && m[2] > 0) ahead(m[0], m[1], m[2]);
    } else if (stage && MUSIC_FILES.includes(file) && (host.frames | 0) > stageFrame + MUSIC_AFTER_FRAMES && now - stageAt < 120000) {
      const m = known[stage];
      if (!m || m[0] !== file || m[1] !== position || m[2] !== n) {
        known[stage] = [file, position, n];
        try {
          const kept = JSON.parse(localStorage.getItem(STAGE_MUSIC_KEY) || '{}');
          kept[stage] = [file, position, n];
          localStorage.setItem(STAGE_MUSIC_KEY, JSON.stringify(kept));
        } catch { /* not kept */ }
      }
      stage = null;
    }
  };
}

function trackGameReads(fs, host, trace) {
  host.readsPending = 0;
  const log = trace ? (window.mbrReadTrace = []) : null;
  const note = (fd, position, n, waited) => {
    const f = fs.fds.get(fd);
    if (log && f && f.kind === 'game' && n > 0) log.push([host.frames, f.g.key, position, n, waited]);
  };
  const read = fs.read.bind(fs), readSync = fs.readSync.bind(fs);
  const seen = (fd, position, n) => {
    if (!host.onGameRead) return;
    const f = fs.fds.get(fd);
    if (f && f.kind === 'game' && n > 0) host.onGameRead(f.g.key, position, n);
  };
  fs.read = async (fd, dst, position, opts) => {
    seen(fd, position, dst.length);
    host.readsPending++;
    try { const n = await read(fd, dst, position, opts); note(fd, position, n, 1); return n; }
    finally { host.readsPending--; }
  };
  fs.readSync = (fd, dst, position) => {
    const n = readSync(fd, dst, position);
    seen(fd, position, dst.length);
    if (log) note(fd, position, n, 0);
    return n;
  };
}

// ------------------------------------------------------------ a fight's load
// The game loads a fight in a scene of its own (the dword at 0x7ca584, which the main loop at
// 0x44cc67 switches on; 1 is the fight), and leaves it when its loader thread has read both
// characters and the stage:
//   8   Arcade and VS: the VS screen, about 115 frames that end in black;
//   13  the attract demo, from the title left alone: black, then "Now Loading..."
// From a server that is 45 MB, 40 s at 10 Mbit/s, and the game holds its picture all along, with
// nothing to tell it from a hang (ActCadenza issue #1: "the screen turns completely black and the
// game gets stuck there"; the title "switches to the loading screen and gets stuck"). So when the
// scene has run past its own screen and the loader is waiting for the network, the page's loading
// screen (lib/loading-screen.js) takes the canvas's place until the fight appears, with what has
// been downloaded since the scene began. With everything at hand the fight starts before then
// (after 75 frames of scene 8 and 123 of scene 13 in a headless run), and the screen never shows.
//
// Waiting for the network: the game's reads have been waiting for a quarter of a second without
// a break (host.readsPending, trackGameReads). A load that runs long for another reason gets the
// screen as well, four seconds later.
const GAME_SCENE = 0x7ca584;
const FIGHT_LOAD_SCENES = new Map([[8, 130], [13, 60]]); // scene -> frames of its own screen to leave alone
const FIGHT_LOAD_WAITING = 15;  // frames in a row with a read waiting: the network is what it waits for
const FIGHT_LOAD_LATE = 240;    // frames past the scene's own screen after which the screen shows whatever the reason
function fightLoading(host, loading) {
  let since = -1, bytes = 0, waiting = 0, up = false; // since: the frame at which the loading scene began
  return (frame) => {
    const h = host.heap;
    if (!h || h.length <= GAME_SCENE + 3) return;
    const scene = h[GAME_SCENE] | (h[GAME_SCENE + 1] << 8) | (h[GAME_SCENE + 2] << 16) | (h[GAME_SCENE + 3] << 24);
    const lead = FIGHT_LOAD_SCENES.get(scene);
    if (lead === undefined) {
      if (since >= 0) { since = -1; if (up) { up = false; loading.away(); } }
      return;
    }
    if (since < 0) { since = frame; bytes = loading.count(); waiting = 0; }
    waiting = host.readsPending > 0 ? waiting + 1 : 0;
    const over = frame - since - lead;
    if (!up && over >= 0 && (waiting >= FIGHT_LOAD_WAITING || over >= FIGHT_LOAD_LATE)) {
      up = true;
      loading.again(t('play.loadingFight'), bytes);
    }
  };
}

// ------------------------------------------------------------ ending screen
const GAME_QUIT = /^(ExitProcess\(\d+\)|WM_QUIT)$/;

function showEnding() {
  const again = $('play-again');
  document.body.classList.add('ended');
  $('canvas').style.visibility = 'hidden';
  $('ending').hidden = false;
  status(() => t('play.gameClosed'), 'stop');
  const restart = () => location.reload();
  again.addEventListener('click', restart);
  let keys = ['Enter', 'NumpadEnter', 'Space'];
  try { keys = keys.concat(keysOf(loadControls(), 'P1.A')); } catch { /* default keys */ }
  window.addEventListener('keydown', (e) => {
    if (e.repeat || !keys.includes(e.code) || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    restart();
  });
  again.focus({ preventScroll: true });
}

// ------------------------------------------------------------ host object for the runtime
function makeHost(fs, cfg) {
  const host = {
    fs,
    stats: { readsSync: 0, readsAsync: 0, readWaitMs: 0, bytesRead: 0, readErrors: 0 },
    listing: [],
    stop: null,
    frames: 0,
    frameTimes: cfg.collect ? [] : null,
    canvasShots: {},
    recent: [],
    onFrame(frame, presented, t, shown = t) {
      host.frames = frame;
      if (host.touchFrame) host.touchFrame(frame); // SP / EX / AD motions are counted in game frames
      if (host.frameTimes) host.frameTimes.push(frame, presented, t);
      if (host.latency) host.latency.frame(presented, t, shown);
      const r = host.recent;
      r.push(t);
      if (r.length > 120) r.shift();
      if (frame % 30 === 0 && r.length > 1) {
        const fps = (r.length - 1) * 1000 / (r[r.length - 1] - r[0]);
        status(`${fps.toFixed(1)} fps`, 'live');
        if (host.latency) showLatency(host.latency, host.audio);
        if (host.onProgress) host.onProgress(frame, fps);
      }
    },
    onCanvas(frame, canvas) { host.canvasShots[frame] = canvas.toDataURL('image/png'); },
    onStop(why, ok, calls, traps, unimplemented) { host.stop = { why, ok, calls, traps, unimplemented }; },
  };
  return host;
}

function touchedPages(buffer, boundary) {
  const words = new Uint32Array(buffer, 0, buffer.byteLength >>> 2);
  const pageWords = 16384;
  let guest = 0, host = 0, highest = 0;
  for (let p = 0; p * pageWords < words.length; p++) {
    const end = Math.min(words.length, (p + 1) * pageWords);
    let used = false;
    for (let i = p * pageWords; i < end; i++) if (words[i] !== 0) { used = true; break; }
    if (!used) continue;
    if (p * 65536 < boundary) { guest++; highest = p; } else host++;
  }
  return { guestMiB: guest / 16, hostMiB: host / 16, highestGuestAddress: (highest + 1) * 65536, totalMiB: buffer.byteLength / 1048576 };
}

function glRenderer() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return 'no WebGL2';
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const r = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return r;
  } catch (e) { return `error: ${e.message}`; }
}

// ------------------------------------------------------------ sound UI & unlock
function soundUi(a) {
  const b = $('sound');
  const muted = a.isMuted ? a.isMuted() : !!a.summary().mute;
  const active = a.state === 'on' && !muted;
  const clsState = a.state === 'on' && muted ? 'muted' : a.state;
  b.hidden = false;
  b.disabled = a.state !== 'waiting' && a.state !== 'on';
  b.className = `sound ${clsState}`;
  b.setAttribute('aria-pressed', String(active));
  b.title = a.state === 'on' ? (muted ? t('play.soundUnmuteTitle') : t('play.soundMuteTitle')) : '';
  b.textContent = {
    waiting: t('play.soundWaiting'),
    starting: t('play.soundStarting'),
    on: t('play.soundOn'),
    muted: t('play.soundMuted'),
    failed: t('play.soundFailed', { error: a.error }),
  }[clsState] || t('play.soundOff');
  const mb = $('mob-sound');
  if (mb) {
    mb.hidden = false;
    mb.disabled = a.state !== 'waiting' && a.state !== 'on';
    mb.className = `mhud-btn ${clsState}`;
    mb.setAttribute('aria-pressed', String(active));
    mb.textContent = {
      waiting: t('play.mobSoundWaiting'),
      starting: t('play.mobSoundStarting'),
      on: t('play.mobSoundOn'),
      muted: t('play.mobSoundMuted'),
      failed: t('play.mobSoundFailed'),
    }[clsState] || t('play.sound');
  }
  const md = $('md-sound');
  if (md) {
    md.hidden = false;
    md.disabled = a.state !== 'waiting' && a.state !== 'on';
    md.classList.toggle('muted', clsState === 'muted');
    md.setAttribute('aria-pressed', String(active));
    md.textContent = {
      waiting: t('play.mdSoundWaiting'),
      starting: t('play.soundStarting'),
      on: t('play.mdSoundOn'),
      muted: t('play.mdSoundMuted'),
      failed: t('play.soundFailed', { error: a.error }),
    }[clsState] || t('play.soundOff');
  }
}

function wireSound(audio, autostart) {
  let startedAt = -1e9;
  let armed = false, watched = false;
  const arm = () => {
    if (armed) return;
    armed = true;
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('touchend', unlock, { capture: true, passive: true });
    window.addEventListener('keydown', unlock, true);
  };
  const disarm = () => {
    if (!armed) return;
    armed = false;
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('touchend', unlock, true);
    window.removeEventListener('keydown', unlock, true);
  };
  const settle = () => {
    if (audio.state === 'failed') { disarm(); return; }
    const ctx = audio.ctx;
    if (ctx && !watched) {
      watched = true;
      ctx.addEventListener('statechange', settle);
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') settle(); });
    }
    if (audio.state === 'on' && ctx && ctx.state === 'running') disarm();
    else arm();
  };
  function unlock() {
    if (audio.state === 'waiting') {
      startedAt = performance.now();
      audio.start();
    } else if (audio.ensureRunning) {
      audio.ensureRunning();
    }
    settle();
  }
  const onButton = () => {
    if (audio.state === 'waiting') {
      startedAt = performance.now();
      audio.start();
    } else if (audio.state === 'on' && performance.now() - startedAt > 350) {
      audio.toggleMute();
    } else if (audio.ensureRunning) {
      audio.ensureRunning();
    }
  };
  $('sound').addEventListener('click', onButton);
  const mb = $('mob-sound');
  if (mb) mb.addEventListener('click', onButton);
  const md = $('md-sound');
  if (md) md.addEventListener('click', onButton);
  arm();
  if (autostart) {
    const tryStart = setInterval(() => { if (audio.state === 'waiting') { clearInterval(tryStart); unlock(); } }, 50);
  }
  return settle;
}

function setupWakeLock() {
  if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return () => {};
  let lock = null;
  let active = true;
  const acquire = async () => {
    if (!active || document.visibilityState !== 'visible' || lock) return;
    try {
      lock = await navigator.wakeLock.request('screen');
      gesture(false);
      lock.addEventListener('release', () => { lock = null; gesture(active); });
    } catch { /* ignored */ }
  };
  const onVis = () => { if (document.visibilityState === 'visible') acquire(); };
  const onGesture = () => { acquire(); };
  let listening = false;
  const gesture = (on) => {
    if (on === listening) return;
    listening = on;
    if (on) window.addEventListener('pointerdown', onGesture, { capture: true, passive: true });
    else window.removeEventListener('pointerdown', onGesture, true);
  };
  const release = () => {
    active = false;
    document.removeEventListener('visibilitychange', onVis);
    gesture(false);
    window.removeEventListener('pagehide', release);
    if (lock) { lock.release().catch(() => {}); lock = null; }
  };
  document.addEventListener('visibilitychange', onVis);
  gesture(true);
  window.addEventListener('pagehide', release);
  acquire();
  return release;
}

// Act Cadenza's own pause flag at 0x7ee4d0 (1 while Pause/Practice menu is open, 0 otherwise).
const GAME_PAUSE_FLAG = 0x7ee4d0;
function gamePauseState(host) {
  const h = host.heap;
  if (!h || h.length <= GAME_PAUSE_FLAG) return null;
  return h[GAME_PAUSE_FLAG] === 1;
}

// Act Cadenza player structs: P1 at 0x7ad8f4 (active 0x7ad8f0), P2 at 0x7b02d8 (active 0x7b02d4),
// stride 0x29e4. Byte +0x2ac is the character's facing used by physics & command motions (0 = right, 1 = left).
const PLAYER_ACTIVE = [0, 0x7ad8f0, 0x7b02d4];
const PLAYER_FACING = [0, 0x7adba0, 0x7b0584];
function gamePlayerFacing(host, player = 1) {
  const h = host.heap;
  const act = PLAYER_ACTIVE[player], fac = PLAYER_FACING[player];
  if (!h || !act || h.length <= fac || !h[act]) return null;
  const v = h[fac];
  return v === 0 ? 'right' : (v === 1 ? 'left' : null);
}

const PAUSE_CHECK_MS = 250;

function wireKeyboardPause({ pagePause, pageHeld, gamePaused }) {
  let check = 0;
  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return;
    let c;
    try { c = currentControls(); } catch { return; }
    const escToo = e.code === PAGE_PAUSE && !Object.values(c.keys).some((ks) => Array.isArray(ks) && ks.includes(PAGE_PAUSE));
    if (!keysOf(c, 'PAUSE').includes(e.code) && !escToo) return;
    if (document.querySelector('dialog[open]') || document.body.classList.contains('ended')) return;
    clearTimeout(check);
    if (pageHeld()) {
      e.stopImmediatePropagation();
      e.preventDefault();
      pagePause(false);
      return;
    }
    if (gamePaused() !== false) return;
    check = setTimeout(() => {
      if (gamePaused() === false && !document.querySelector('dialog[open]')) pagePause(true);
    }, PAUSE_CHECK_MS);
  }, true);
}

function wireMobileUi({ touch, pages, fullscreen, pause, gamePaused = () => null }) {
  const pauseBtn = $('mob-pause');
  let pageHolds = false, pauseCheck = 0, statusWas = '', deskWas = '', pausedLabel = '', note = null;
  // What a pause held by the page shows, in the page's language: the button, and while it holds,
  // "Paused" on the two status lines (what they said is kept for the resume) and the note over
  // the picture. Also called after a change of language, once the status line is painted again.
  const paintPause = (on) => {
    pauseBtn.textContent = on ? t('common.resume') : t('common.pause');
    pauseBtn.setAttribute('aria-label', on ? t('play.resumeGameAria') : t('play.pauseGameAria'));
    const what = $('pause-what');
    if (what) what.textContent = on ? t('common.resume') : t('common.pause');
    if (!on) return;
    const st = $('mob-status'), pill = $('mob-fps'), desk = $('status'), lbl = $('status-lbl');
    pausedLabel = t('play.paused');
    if (st) { statusWas = st.textContent; st.textContent = pausedLabel; }
    if (pill) pill.dataset.state = 'stop';
    if (desk) { deskWas = desk.textContent; desk.textContent = pausedLabel; if (lbl) lbl.textContent = t('play.status'); }
    if (note) {
      let key = null;
      try { key = keysOf(loadControls(), 'PAUSE')[0] || null; } catch { key = null; }
      note.textContent = key ? t('play.pausedResumeHint', { key: keyLabel(key) }) : pausedLabel;
      note.style.fontStyle = getUiLanguage() === 'ja' ? 'normal' : 'italic';
    }
  };
  const pagePause = (on) => {
    if (!pause || !pauseBtn || on === pageHolds) return;
    pageHolds = on;
    pauseBtn.classList.toggle('waiting', on);
    document.body.classList.toggle('page-paused', on);
    const st = $('mob-status'), pill = $('mob-fps'), desk = $('status'), lbl = $('status-lbl');
    if (on) {
      touch.releaseAll();
      pause.hold();
      if (!document.body.classList.contains('mobile')) {
        note = document.createElement('p');
        note.setAttribute('role', 'status');
        note.style.cssText = 'align-self:center;justify-self:center;z-index:5;margin:0;padding:.45em 1.3em;border-radius:999px;'
          + 'background:rgb(4 10 24 / .82);box-shadow:0 0 0 1px rgb(228 238 252 / .42);color:#fff;font:1.3rem/1.3 var(--mb-serif, serif);pointer-events:none;';
        $('screen').append(note);
      }
      paintPause(true);
    } else {
      paintPause(false);
      if (st && st.textContent === pausedLabel) st.textContent = statusWas;
      if (pill) pill.dataset.state = 'live';
      if (desk && desk.textContent === pausedLabel) {
        desk.textContent = deskWas;
        if (lbl && /\bfps\b/.test(deskWas)) lbl.textContent = t('play.frameRate');
      }
      if (note) { note.remove(); note = null; }
      pause.release();
    }
  };
  if (pauseBtn && pause && typeof ResizeObserver === 'function') {
    let redraw = 0;
    new ResizeObserver(() => {
      if (!pageHolds) return;
      clearTimeout(redraw);
      redraw = setTimeout(() => { if (pageHolds) pause.step(); }, 120);
    }).observe($('canvas'));
  }
  if (pauseBtn) {
    pauseBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      clearTimeout(pauseCheck);
      if (pageHolds) { pagePause(false); return; }
      const was = gamePaused();
      touch.triggerPause(e.timeStamp);
      if (was !== false) return;
      pauseCheck = setTimeout(() => {
        if (gamePaused() === false && !document.querySelector('dialog[open]')) pagePause(true);
      }, PAUSE_CHECK_MS);
    });
  }

  const drawer = $('mobile-drawer');
  const reduceMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  let drawerHolds = false;
  const holdGame = (on) => {
    if (!pause || on === drawerHolds) return;
    drawerHolds = on;
    if (on) pause.hold(); else pause.release();
  };
  const openDrawer = () => {
    if (!drawer || drawer.open) return;
    if (touch.isEditing()) touch.setEditMode(false);
    drawer.classList.remove('closing');
    touch.releaseAll();
    window.dispatchEvent(new Event('blur'));
    syncFullscreenBtn();
    holdGame(true);
    const st = $('md-status');
    if (st && pause && /\bfps\b/.test(st.textContent)) st.textContent = t('play.paused');
    drawer.showModal();
  };
  if (drawer) drawer.addEventListener('close', () => { drawer.returnValue = ''; holdGame(false); });
  const closeDrawer = (instant = false) => {
    if (!drawer || !drawer.open) return;
    if (instant || reduceMotion()) { drawer.classList.remove('closing'); drawer.close(); return; }
    if (drawer.classList.contains('closing')) return;
    drawer.classList.add('closing');
    setTimeout(() => {
      drawer.classList.remove('closing');
      if (drawer.open) drawer.close();
    }, 185);
  };

  const menuBtn = $('mob-menu-btn');
  if (menuBtn) menuBtn.addEventListener('click', openDrawer);
  const closeBtn = $('mob-drawer-close');
  if (closeBtn) closeBtn.addEventListener('click', () => closeDrawer(false));
  if (drawer) {
    drawer.addEventListener('cancel', (e) => { e.preventDefault(); closeDrawer(false); });
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e) => {
        const r = drawer.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      drawer.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
      drawer.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e)) closeDrawer(false); });
    }
  }

  const wirePageBtn = (id, openFn) => {
    const el = $(id);
    if (el) el.addEventListener('click', () => { closeDrawer(true); openFn(); });
  };
  wirePageBtn('md-guide', pages.openGuide);
  wirePageBtn('md-settings', pages.openSettings);
  wirePageBtn('md-controls', pages.open);
  wirePageBtn('md-music', pages.openMusic);

  const fsBtn = $('md-fullscreen');
  const iosHint = $('md-ios-hint');
  const isStandalone = window.matchMedia('(display-mode: fullscreen)').matches
    || window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  const isInFullscreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  let autoLandscapeFs = false;
  let userDeclinedFs = false;
  let wasLandscape = false;
  const allowAutoFs = params.get('fullscreen') !== 'off';

  const syncFullscreenBtn = () => {
    const avail = fullscreenAvailable($('stage'));
    if (fsBtn) {
      fsBtn.hidden = !avail;
      fsBtn.textContent = isInFullscreen() ? t('play.leaveFullscreenShort') : t('play.fullscreenShort');
    }
    if (iosHint) iosHint.hidden = avail || isStandalone || !isIos;
  };
  const tryEnterLandscapeFs = (e) => {
    if (!allowAutoFs || userDeclinedFs || !document.body.classList.contains('mobile-landscape')) return;
    if (!fullscreenAvailable($('stage')) || isInFullscreen()) return;
    if (touch.isEditing() || (drawer && drawer.open) || document.querySelector('dialog.page-overlay[open]')) return;
    if (e && e.target && e.target.closest && e.target.closest('#mob-menu-btn, #mobile-drawer, .tc-edit-bar')) return;
    autoLandscapeFs = true;
    fullscreen.enter();
  };
  let fsGesture = false;
  const syncFsGesture = () => {
    const want = allowAutoFs && !userDeclinedFs && document.body.classList.contains('mobile-landscape')
      && fullscreenAvailable($('stage')) && !isInFullscreen();
    if (want === fsGesture) return;
    fsGesture = want;
    if (want) {
      window.addEventListener('pointerdown', tryEnterLandscapeFs, { capture: true, passive: true });
      window.addEventListener('touchend', tryEnterLandscapeFs, { capture: true, passive: true });
    } else {
      window.removeEventListener('pointerdown', tryEnterLandscapeFs, true);
      window.removeEventListener('touchend', tryEnterLandscapeFs, true);
    }
  };
  const syncLandscapeFs = () => {
    const landscape = document.body.classList.contains('mobile-landscape');
    if (landscape && !wasLandscape) {
      wasLandscape = true;
      userDeclinedFs = false;
      window.scrollTo(0, 1);
      if (navigator.userActivation && navigator.userActivation.isActive) tryEnterLandscapeFs(null);
    } else if (!landscape && wasLandscape) {
      wasLandscape = false;
      userDeclinedFs = false;
      if (autoLandscapeFs && isInFullscreen()) fullscreen.exit();
      autoLandscapeFs = false;
    }
    syncFsGesture();
  };
  if (fsBtn) {
    fsBtn.addEventListener('click', () => {
      if (isInFullscreen()) { userDeclinedFs = true; autoLandscapeFs = false; }
      else { userDeclinedFs = false; }
      closeDrawer(true);
      fullscreen.toggle();
      syncFsGesture();
    });
  }
  const onFsChange = () => {
    if (!isInFullscreen() && wasLandscape && autoLandscapeFs) {
      userDeclinedFs = true;
      autoLandscapeFs = false;
    }
    syncFullscreenBtn();
    syncFsGesture();
    requestAnimationFrame(() => fullscreen.layout());
  };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);
  new MutationObserver(syncFsGesture).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', syncLandscapeFs);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', syncLandscapeFs);
  window.addEventListener('orientationchange', () => setTimeout(syncLandscapeFs, 80));
  syncFullscreenBtn();
  syncLandscapeFs();

  const modeBtns = drawer ? [...drawer.querySelectorAll('[data-tc-mode]')] : [];
  const layoutBtns = drawer ? [...drawer.querySelectorAll('[data-tc-layout]')] : [];
  const macroBtns = drawer ? [...drawer.querySelectorAll('[data-tc-macros]')] : [];
  const specialsBtns = drawer ? [...drawer.querySelectorAll('[data-tc-specials]')] : [];
  const shoulderBtns = drawer ? [...drawer.querySelectorAll('[data-tc-shoulders]')] : [];
  const visBtns = drawer ? [...drawer.querySelectorAll('[data-tc-vis]')] : [];
  const adjustBtn = $('md-tc-adjust');
  const scaleEl = $('md-tc-scale');
  const opacityEl = $('md-tc-opacity');
  const hapRow = $('md-tc-haptics-row');
  const hapEl = $('md-tc-haptics');
  const padNote = $('md-pad-note');

  for (const b of modeBtns) b.addEventListener('click', () => touch.setPrefs({ mode: b.dataset.tcMode }));
  for (const b of layoutBtns) b.addEventListener('click', () => touch.setPrefs({ layout: b.dataset.tcLayout }));
  for (const b of macroBtns) b.addEventListener('click', () => touch.setPrefs({ macros: b.dataset.tcMacros }));
  for (const b of specialsBtns) b.addEventListener('click', () => touch.setPrefs({ specials: b.dataset.tcSpecials }));
  for (const b of shoulderBtns) b.addEventListener('click', () => touch.setPrefs({ shoulders: b.dataset.tcShoulders }));
  for (const b of visBtns) b.addEventListener('click', () => touch.setPrefs({ visibility: b.dataset.tcVis }));
  if (adjustBtn) {
    adjustBtn.addEventListener('click', () => {
      closeDrawer(true);
      touch.setEditMode(true);
    });
  }
  if (scaleEl) scaleEl.addEventListener('input', () => touch.setPrefs({ scale: Number(scaleEl.value) }));
  if (opacityEl) opacityEl.addEventListener('input', () => touch.setPrefs({ opacity: Number(opacityEl.value) }));
  if (hapEl) hapEl.addEventListener('change', () => touch.setPrefs({ haptics: hapEl.checked }));
  if (hapRow && !touch.canVibrate) hapRow.hidden = true;

  let lastLayout = '', lastMacros = '', lastShoulders = '', lastSpecials = '';
  touch.onChange((p, { hasGamepad, hidden }) => {
    // nothing to arrange while the on-screen pad is off (or put away for a controller)
    if (adjustBtn) adjustBtn.disabled = !!hidden;
    for (const b of modeBtns) b.setAttribute('aria-pressed', String(b.dataset.tcMode === p.mode));
    for (const b of layoutBtns) b.setAttribute('aria-pressed', String(b.dataset.tcLayout === p.layout));
    for (const b of macroBtns) b.setAttribute('aria-pressed', String(b.dataset.tcMacros === p.macros));
    for (const b of specialsBtns) b.setAttribute('aria-pressed', String(b.dataset.tcSpecials === p.specials));
    for (const b of shoulderBtns) b.setAttribute('aria-pressed', String(b.dataset.tcShoulders === p.shoulders));
    for (const b of visBtns) b.setAttribute('aria-pressed', String(b.dataset.tcVis === p.visibility));
    if (scaleEl) scaleEl.value = String(p.scale);
    if (opacityEl) opacityEl.value = String(p.opacity);
    if (hapEl) hapEl.checked = !!p.haptics;
    if (padNote) padNote.hidden = !(hasGamepad && p.visibility === 'auto');
    if (p.layout !== lastLayout || p.macros !== lastMacros || p.shoulders !== lastShoulders || p.specials !== lastSpecials) {
      lastLayout = p.layout;
      lastMacros = p.macros;
      lastShoulders = p.shoulders;
      lastSpecials = p.specials;
      fullscreen.layout();
    }
  });

  $('stage').addEventListener('selectstart', (e) => {
    if (document.body.classList.contains('mobile')) e.preventDefault();
  });

  const tip = $('mobile-tip');
  const TIP_KEY = 'mbac.touchTipSeen', TIP_MS = 14000;
  const tipSeen = (() => { try { return localStorage.getItem(TIP_KEY) === '1'; } catch { return false; } })();
  if (tip && !tipSeen) {
    const fpsPill = $('mob-fps');
    const waitForGame = setInterval(() => {
      const state = fpsPill ? fpsPill.dataset.state : 'live';
      if (state === 'load') return;
      clearInterval(waitForGame);
      const cl = document.body.classList;
      if (state !== 'live' || !cl.contains('mobile') || cl.contains('tc-overlay-hidden') || cl.contains('ended')) return;
      tip.hidden = false;
      setTimeout(() => {
        tip.classList.add('out');
        setTimeout(() => { tip.hidden = true; }, 450);
        try { localStorage.setItem(TIP_KEY, '1'); } catch { /* ignore */ }
      }, TIP_MS);
    }, 400);
  }

  const hint = $('mobile-rotate-hint');
  const dismissBtn = $('mob-rotate-dismiss');
  const HINT_KEY = 'mbac.rotateHintDismissed';
  const dismissed = (() => { try { return sessionStorage.getItem(HINT_KEY) === '1'; } catch { return false; } })();
  if (hint && !dismissed) hint.hidden = false;
  if (dismissBtn && hint) {
    dismissBtn.addEventListener('click', () => {
      hint.hidden = true;
      try { sessionStorage.setItem(HINT_KEY, '1'); } catch { /* ignore */ }
      fullscreen.layout();
    });
  }
  // The page's language changed: its fixed text and the status line have been painted again, and
  // what this part of the page had put over them goes back on.
  const refreshLanguage = () => {
    syncFullscreenBtn();
    touch.refreshLanguage();
    if (pauseBtn && pageHolds) paintPause(true);
    const md = $('md-status');
    if (drawerHolds && md && /\bfps\b/.test(md.textContent)) md.textContent = t('play.paused');
  };
  return { pagePause, pageHeld: () => pageHolds, syncFullscreenBtn, refreshLanguage };
}

function wirePhonePads(host, { pagePause = null, pageHeld = () => false, gamePaused = () => null } = {}) {
  const btn = $('phone-pads');
  const dlg = $('pad-dialog');
  if (!btn || !dlg) return null;
  const roomEl = $('pd-room');
  const warnEl = $('pd-warn');
  let lastQrKey = '';
  let lastPadStatus = null;
  const renderQrs = (padHost, loopbackOnly = false) => {
    const lang = getUiLanguage();
    const key = `${padHost.room}|${padHost.padUrl(1, lang)}|${loopbackOnly}|${lang}`;
    if (key === lastQrKey) return;
    lastQrKey = key;
    // the start of the code, as a name for the room: nobody types it (it is in the QR codes)
    roomEl.textContent = padHost.room.slice(0, 6);
    roomEl.title = t('play.pdRoomTitle', { room: padHost.room });
    for (const p of [1, 2]) {
      const url = padHost.padUrl(p, lang);
      const box = $(`pd-qr-${p}`);
      // no code that no phone could open: the warning says how to start the server instead
      if (box) box.innerHTML = loopbackOnly ? '' : qrSvg(url, { label: t('play.pdQrAria', { p }) });
    }
  };
  const warn = (st) => {
    const text = st.replaced ? t('play.pdWarnReplaced')
      : st.lost ? t('play.pdWarnLost')
        : !st.available ? t('play.pdWarnNoServer')
          : st.loopbackOnly ? t('play.pdWarnLoopback') : '';
    warnEl.textContent = text;
    warnEl.hidden = !text;
  };
  // A pad's Pause, as the keyboard's (wireKeyboardPause): it resumes a game the page holds;
  // otherwise the game gets its Pause key, and if it has no pause of its own just now (menus,
  // character select) the page holds the game instead.
  let pauseCheck = 0;
  const onPause = () => {
    if (!pagePause || document.body.classList.contains('ended')) return false;
    clearTimeout(pauseCheck);
    if (pageHeld()) { pagePause(false); return true; }
    if (document.querySelector('dialog[open]')) return false;
    if (gamePaused() !== false) return false;
    pauseCheck = setTimeout(() => {
      if (gamePaused() === false && !pageHeld() && !document.querySelector('dialog[open]')) pagePause(true);
    }, PAUSE_CHECK_MS);
    return false;
  };
  const labelFor = (s) => {
    if (!s.connected) return s.pending ? t('play.pdConnecting') : t('play.pdWaiting');
    const ms = Number.isFinite(s.rttMs) ? ` · ${s.rttMs} ms` : '';
    return s.transport === 'lan' ? `Wi-Fi LAN${ms}` : `Wi-Fi P2P${ms}`;
  };
  const paintPadStatus = (st) => {
    lastPadStatus = st;
    const active = [];
    for (const p of [1, 2]) {
      const s = st.slots[p];
      if (s.connected) active.push(`P${p}`);
      const card = dlg.querySelector(`.pd-card[data-player="${p}"]`);
      if (card) card.dataset.connected = s.connected ? '1' : '0';
      const statusEl = $(`pd-status-${p}`);
      if (statusEl) statusEl.textContent = labelFor(s);
      const kick = dlg.querySelector(`[data-pd-kick="${p}"]`);
      if (kick) kick.hidden = !s.connected;
    }
    btn.textContent = active.length ? t('play.phonePadsActive', { players: active.join(' + ') }) : t('play.phonePads');
    btn.classList.toggle('on', active.length > 0);
    if (probed) warn(st);
    if (st.available) renderQrs(padHost, st.loopbackOnly);
  };
  const padHost = createPadHost({
    resume: true,
    onPause,
    onInput: (_p, ts) => { if (host.latency) host.latency.touch(ts); },
    onStatus: paintPadStatus,
  });
  let probed = false; // the server has been asked: only then is "no server" known
  const begin = async () => {
    host.remotePadActive = true;
    if (host.refreshControls) host.refreshControls();
    const res = await padHost.start();
    probed = true;
    renderQrs(padHost, !!res.loopbackOnly);
    return res;
  };
  const open = async () => {
    const res = await begin();
    warn({ available: res.available, loopbackOnly: res.loopbackOnly, replaced: false });
    if (!dlg.open) dlg.showModal();
  };
  btn.addEventListener('click', open);
  // After a reload of this tab the room code is the same (lib/remote-pad.js): the phones that
  // were paired are waiting in it, and get the game page back without a new scan.
  if (padHost.shouldResume) begin().catch(() => {});
  $('pd-close').addEventListener('click', () => dlg.close());
  $('pd-new-room').addEventListener('click', () => { padHost.newRoom(); });
  for (const p of [1, 2]) {
    const copy = dlg.querySelector(`[data-pd-copy="${p}"]`);
    if (copy) {
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(padHost.padUrl(p, getUiLanguage()));
          copy.textContent = t('play.pdCopied');
          setTimeout(() => { copy.textContent = t('play.pdCopyLink'); }, 1200);
        } catch { /* clipboard unavailable */ }
      });
    }
    const kick = dlg.querySelector(`[data-pd-kick="${p}"]`);
    if (kick) kick.addEventListener('click', () => padHost.disconnectPlayer(p));
  }
  dlg.addEventListener('close', () => {
    dlg.returnValue = '';
    $('canvas')?.focus({ preventScroll: true });
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOut = false;
    dlg.addEventListener('pointerdown', (e) => { pressedOut = outside(e); });
    dlg.addEventListener('pointerup', (e) => { if (pressedOut && outside(e)) dlg.close(); });
  }
  padHost.refreshUi = () => { if (lastPadStatus) paintPadStatus(lastPadStatus); };
  window.mbrPads = padHost;
  return padHost;
}

// ------------------------------------------------------------ user-area helpers for unattended runs
function emptyUserArea(fs) {
  const walk = (dir) => {
    for (const e of fs.list(dir)) {
      if (e.area !== 'user') continue;
      const p = `${dir}\\${e.name}`;
      if (e.isDir) { walk(p); try { fs.rmdir(p); } catch { /* mounted root or non-empty */ } }
      else fs.unlink(p);
    }
  };
  for (const m of MOUNTS) {
    walk(m.path);
    for (const d of m.userDirs || []) {
      try { fs.mkdir(`${m.path}\\${d}`); } catch { /* already exists */ }
    }
  }
}

async function post(url, body, type) {
  const r = await fetch(url, { method: 'POST', body, headers: { 'content-type': type || 'application/octet-stream' } });
  if (!r.ok) throw new Error(`POST ${url}: ${r.status}`);
}

function readTree(FS, dir, out = []) {
  let names;
  try { names = FS.readdir(dir); } catch { return out; }
  for (const n of names) {
    if (n === '.' || n === '..') continue;
    const p = `${dir}/${n}`;
    const st = FS.stat(p);
    if (FS.isDir(st.mode)) readTree(FS, p, out); else out.push(p);
  }
  return out;
}

// ------------------------------------------------------------ main
async function main() {
  const loading = createLoadingScreen({ skip: !!params.get('run') });
  watchKeys();
  layoutCanvas();
  watchBasics();
  window.addEventListener('resize', layoutCanvas);
  const fullscreen = setupFullscreen({
    stage: $('stage'), canvas: $('canvas'), button: $('fullscreen'), relayout: layoutCanvas, params,
    auto: !params.get('run'), scaling: prefs.scaling,
  });
  window.mbrFullscreen = fullscreen;
  const relayoutMobile = () => fullscreen.layout();
  if (window.visualViewport) window.visualViewport.addEventListener('resize', relayoutMobile);
  window.addEventListener('orientationchange', () => setTimeout(relayoutMobile, 60));
  if (typeof ResizeObserver === 'function') {
    let pending = 0;
    const refit = new ResizeObserver(() => {
      if (!pending) pending = requestAnimationFrame(() => { pending = 0; fullscreen.layout(); });
    });
    refit.observe($('message'));
    refit.observe(document.body);
  }
  const t0 = performance.now();
  const timing = {};

  let cfg = { env: {}, files: {}, seed: [], collect: false };
  if (params.get('run')) {
    const sameSite = (u) => /^https?:$/.test(u.protocol) && u.origin === location.origin;
    let runUrl = null;
    try { runUrl = new URL(params.get('run'), location.href); } catch { runUrl = null; }
    if (!runUrl || !sameSite(runUrl)) {
      show('error', `Run configuration ${esc(params.get('run'))} was not loaded: it has to be a file of this site.`);
      return;
    }
    const r = await fetch(runUrl, { cache: 'no-store' });
    if (!r.ok) { show('error', `Run configuration ${esc(params.get('run'))} could not be loaded (${r.status}).`); return; }
    if (!sameSite(new URL(r.url))) {
      show('error', `Run configuration ${esc(params.get('run'))} was not loaded: it has to be a file of this site.`);
      return;
    }
    cfg = { env: {}, files: {}, seed: [], collect: true, ...(await r.json()) };
  }
  const fail = async (msg, extra = {}) => {
    show('error', msg);
    status(() => t('play.error'), 'err');
    if (cfg.report) await post(`${cfg.report}/__done`, JSON.stringify({ failed: true, message: msg.replace(/<[^>]+>/g, ''), userAgent: navigator.userAgent, ...extra }), 'application/json').catch(() => {});
  };

  // 1. Mount game bundle & fetch WASM build in parallel
  const mode = params.get('mode') || cfg.mode || (hasJspi ? 'jspi' : 'asyncify');
  const buildName = params.get('build') || cfg.build || `mbr-${mode}`;
  if (mode === 'jspi' && !hasJspi) {
    await fail(t('play.errNoJspiHtml'));
    return;
  }
  const buildUrl = new URL(`./build/${buildName}.mjs`, import.meta.url).href;
  const wasmUrl = new URL(`./build/${buildName}.wasm`, import.meta.url).href;
  const tb = performance.now();
  const buildPromise = import(buildUrl);
  const wasmPromise = fetch(wasmUrl, { credentials: 'same-origin' });
  buildPromise.catch(() => {});
  wasmPromise.catch(() => {});

  status(() => t('play.loadingBundle'), 'load');
  let fs;
  try {
    fs = await mountGameFs({
      mode: 'async',
      mounts: MOUNTS,
      cwd: GUEST_DIR,
      blockSize: 256 << 10,
      // A phone gets a quarter of the cache: the game's own memory is one block of 608 MiB, and a
      // browser on a phone closes a tab that asks for much more. Reads larger than half the cache
      // (a character's data in one read of some 32 MiB) go past it.
      cacheBytes: (document.body.classList.contains('mobile') ? 64 : 256) << 20,
      readAhead: (Number(params.get('readAhead')) || 1024) << 10,
      freshAhead: (Number(params.get('freshAhead')) || 256) << 10,
      onWarning: params.get('run') ? (kind, detail) => console.warn(`[play] storage: ${kind}: ${detail}`) : storageNotices(),
      ...(cfg.vfs || {}),
    });
  } catch (e) {
    if (e && e.code === 'ENOENT') {
      await fail(t('play.errEnoentHtml', { message: esc(e.message) }));
    } else if (e && e.code === 'EBUSY') {
      await fail(t('play.errEbusy'));
    } else {
      await fail(t('play.errStorageOpen', { message: esc(e && e.message || e) }));
    }
    return;
  }
  timing.mountMs = performance.now() - t0;

  // 2. Read mbacPC.exe in parallel with the WASM download
  if (cfg.resetUser) emptyUserArea(fs);
  for (const s of cfg.seed || []) {
    const r = await fetch(s.url, { cache: 'no-store' });
    if (!r.ok) { await fail(`Seed file ${esc(s.url)} could not be fetched (${r.status}).`); return; }
    fs.writeFile(s.path, new Uint8Array(await r.arrayBuffer()));
  }
  const exePromise = fs.readAt(`${GUEST_DIR}\\${EXE_NAME}`, 0, fs.size(`${GUEST_DIR}\\${EXE_NAME}`));
  exePromise.catch(() => {});

  // Game text in Japanese: 06.p's table without its English entries (lib/language.js). It has to
  // be in place before the game reads that table as it starts; the blocks read for it here are
  // ones the game reads then anyway, and the executable and the build go on loading meanwhile.
  // If it cannot be done the game starts in English, whole.
  const language = { asked: prefs.language, active: 'en', hidden: 0, error: null, get tableReads() { return fs.info.overlayReads; } };
  window.mbrLanguage = language;
  if (prefs.language === 'ja') {
    try {
      const { applyJapanese } = await import('./lib/language.js');
      language.hidden = (await applyJapanese(fs, GUEST_DIR)).hidden;
      language.active = 'ja';
    } catch (e) {
      language.error = String(e && e.message || e);
      console.warn(`[play] language: Japanese text was not set up: ${language.error}`);
      if (!params.get('run')) notices.raise('language', () => t('play.langFallbackNotice'));
    }
  }

  status(() => t('play.loadingBuild', { name: buildName }), 'load');
  let createMbr;
  try {
    ({ default: createMbr } = await buildPromise);
  } catch (e) {
    await fail(t('play.errBuildMissingHtml', { name: esc(buildName), message: esc(e && e.message || e) }));
    return;
  }

  // 3. Run configuration
  const exe = await exePromise;
  const unattended = !!params.get('run');
  // When cfg.cfg does not exist yet (first start), Act Cadenza resets app.cfg to its internal
  // defaults (32-bit colour & textures, fullscreen -> flipped to windowed by hle_user32.c).
  // If the user saved app.cfg via Settings before their first start, forward those choices via
  // launcher env vars so Act Cadenza keeps them when it writes its initial app.cfg + cfg.cfg.
  const firstStartEnv = {};
  if (!unattended && fs.exists(`${GUEST_DIR}\\app.cfg`) && !fs.exists(`${GUEST_DIR}\\cfg.cfg`)) {
    try {
      const a = parseAppCfg(await fs.readAt(`${GUEST_DIR}\\app.cfg`, 0, fs.size(`${GUEST_DIR}\\app.cfg`)));
      firstStartEnv.MBR_FULLSCREEN = a.screenMode === 'fullscreen' ? '1' : '0';
      firstStartEnv.MBR_COLOR_DEPTH = String(a.colorDepth);
      const detail = [a.textureColorDepth === 16 ? '1040' : '1041'];
      if (a.cpuPriority) detail.push('1053');
      if (a.noFpsTitle) detail.push('1054');
      if (a.noPreload) detail.push('1055');
      firstStartEnv.MBR_LAUNCHER_DETAIL = detail.join(',');
      if (a.frameRate !== 60) firstStartEnv.MBR_GAME_SPEED = String(a.frameRate);
    } catch { /* damaged app.cfg: let the game reset it */ }
  }
  const env = {
    MBR_EXE: `/${EXE_NAME}`,
    MBR_GUEST_DIR: GUEST_DIR,
    MBR_OVERLAY: '/overlay',
    MBR_USER_NAME: DEFAULT_USER_NAME,
    MBR_COMPUTER_NAME: DEFAULT_COMPUTER_NAME,
    MBR_LOG: unattended ? '/out/hle.log' : '/dev/null',
    MBR_OUT: '/out/frames',
    ...(unattended ? {} : { MBR_FRAMES_LOG: '0' }),
    ...(!unattended && document.body.classList.contains('mobile') ? { MBR_SOUND_AHEAD: '700' } : {}),
    ...firstStartEnv,
    ...prefs.env,
    ...cfg.env,
  };
  if (params.get('pace')) env.MBR_PACE = params.get('pace');
  if (params.get('slice') === '0') env.MBR_THREAD_SLICE = '0';
  if (params.get('sound')) env.MBR_SOUND = params.get('sound') === '0' ? '0' : '1';
  if (params.get('movie')) env.MBR_MOVIE = params.get('movie');

  const host = makeHost(fs, cfg);
  // The browser can take the page's WebGL context away (iOS does when memory runs short, and
  // after a GPU reset): the canvas then shows nothing while the game goes on, a black screen
  // with the frame rate as before. The game cannot build its textures again, so the page says
  // what happened instead (ActCadenza issue #1: a fight that went black at 59.5 fps).
  $('canvas').addEventListener('webglcontextlost', () => {
    console.error('[play] the WebGL context was lost');
    show('error', t('play.errGraphicsLost'));
  }, { once: true });
  if (cfg.persist !== false) {
    const writeNow = () => { if (!host.restarting) fs.flush().catch(() => {}); };
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') writeNow(); });
    window.addEventListener('pagehide', writeNow);
  }
  if (!unattended && fs.persistent) keepStorage();
  trackGameReads(fs, host, params.get('traceReads') === '1');
  loading.track(() => ({ frames: host.frames, pending: host.readsPending || 0 }));
  if (!unattended) {
    host.latency = createLatencyMeter();
    window.addEventListener('keydown', (e) => host.latency.key(e), true);
  }
  host.pause = createPause(() => host.audio, () => { host.recent.length = 0; });
  const pages = attachControls(host, { unattended, runCfg: cfg });
  let releaseWakeLock = () => {};
  let mobileUi = null;
  let padHost = null;
  if (!unattended) {
    if (prefs.mouse) attachMouse($('canvas'));
    attachExtraKeys();
    let editHolds = false;
    const touch = attachTouchControls({
      onPress: (ts) => host.latency && host.latency.touch(ts),
      enableModernSpecials: true,
      getFacing: () => gamePlayerFacing(host, 1),
      onEditChange: (editing) => {
        if (!host.pause || editing === editHolds) return;
        editHolds = editing;
        if (editing) host.pause.hold();
        else host.pause.release();
      },
    });
    window.mbrTouch = touch;
    host.touchFrame = touch.gameFrame;
    attachZoomGuard({
      noteEl: $('zoom-note'),
      ownSelector: '.tc-zone, .tc-specials, .tc-shoulders, #mob-pause',
      enabled: () => document.body.classList.contains('mobile'),
      active: () => !document.querySelector('dialog[open]') && !touch.isEditing(),
      onZoom: () => touch.releaseAll(),
    });
    const gamePaused = () => gamePauseState(host);
    mobileUi = wireMobileUi({ touch, pages, fullscreen, pause: host.pause, gamePaused });
    wireKeyboardPause({ pagePause: mobileUi.pagePause, pageHeld: mobileUi.pageHeld, gamePaused });
    padHost = wirePhonePads(host, { pagePause: mobileUi.pagePause, pageHeld: mobileUi.pageHeld, gamePaused });
    releaseWakeLock = setupWakeLock();
    fullscreen.layout();
  }
  const popupLinks = [
    ['a[href$="settings.html"]', pages.openSettings],
    ['a[href$="guide.html"]', pages.openGuide],
    ['a[href$="music.html"]', pages.openMusic],
  ];
  for (const [selector, open] of unattended ? [] : popupLinks) {
    for (const link of document.querySelectorAll(`.side ${selector}`)) {
      link.addEventListener('click', (e) => {
        if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        open();
      });
    }
  }
  host.onDisplayMode = fullscreen.gameMode;
  const audioCfg = cfg.audio || {};
  let soundSettle = () => {};
  const audio = createAudioOutput({
    workletUrl: new URL('./lib/audio-worklet.js', import.meta.url).href,
    latency: Number(params.get('audioLatency') || audioCfg.latency || prefs.audioLatency) / 1000,
    mute: params.get('mute') === '1' || !!audioCfg.mute,
    volume: prefs.volume,
    onState: (a) => { soundUi(a); soundSettle(); },
  });
  host.audio = audio;
  soundSettle = wireSound(audio, !!audioCfg.autostart);
  if (!unattended) {
    watchUiLanguage(() => {
      paintStatus(); // first: the paused state below keeps what the status line says for the resume
      showKeys();
      fitBasics();
      fullscreen.refreshButton();
      if (mobileUi) mobileUi.refreshLanguage();
      if (padHost && padHost.refreshUi) padHost.refreshUi();
      if (host.audio) soundUi(host.audio);
      if (host.latency) showLatency(host.latency, host.audio);
      notices.refresh();
    });
  }
  const stderr = [];
  let exitCode = null;
  let resolveExit;
  const exited = new Promise((r) => { resolveExit = r; });
  if (cfg.report) {
    let last = 0;
    host.onProgress = (frame, fps) => {
      const now = performance.now();
      if (now - last < 2000) return;
      last = now;
      post(`${cfg.report}/__progress`, JSON.stringify({ frame, fps }), 'application/json').catch(() => {});
    };
  }

  const finishRun = (code) => { if (exitCode === null) { exitCode = code; resolveExit(); } };
  const thrown = (e) => {
    if (e && e.name === 'ExitStatus') { finishRun(e.status); return; }
    stderr.push(`fatal: ${e && e.name ? `${e.name}: ${e.message}\n` : ''}${e && e.stack || e}`);
    console.error(stderr[stderr.length - 1]);
    finishRun(136);
  };
  const recordStop = host.onStop;
  host.onStop = (why, ok, ...rest) => { recordStop(why, ok, ...rest); setTimeout(() => finishRun(ok ? 0 : 2), 0); };
  window.addEventListener('error', (e) => {
    if (!e.error && /ResizeObserver loop/.test(e.message || '')) return;
    thrown(e.error || e.message);
  });
  window.addEventListener('unhandledrejection', (e) => thrown(e.reason));

  status(() => t('play.starting'), 'load');
  holdGameLock();
  let Module;
  try {
    const arg = {
      canvas: $('canvas'),
      mbr: host,
      locateFile: (p) => new URL(`./build/${p}`, import.meta.url).href,
      print: (line) => { stderr.push(line); },
      printErr: (line) => { stderr.push(line); console.log(line); },
      preRun: [(M) => {
        Object.assign(M.ENV, env);
        M.FS.writeFile(`/${EXE_NAME}`, exe);
        M.FS.mkdirTree('/out/frames');
        for (const [path, text] of Object.entries(cfg.files || {})) {
          M.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
          M.FS.writeFile(path, text);
        }
      }],
      onExit: (code) => finishRun(code),
      onAbort: (what) => { stderr.push(`abort: ${what}`); finishRun(134); },
      mbrFiberFailed: thrown,
    };
    if (mode === 'jspi') {
      await new Promise((resolve, reject) => {
        arg.onInstantiateError = reject;
        installJspi(arg, wasmPromise);
        createMbr(arg).then((M) => { Module = M; resolve(); }, reject);
      });
    } else {
      await new Promise((resolve, reject) => {
        arg.instantiateWasm = (imports, receiveInstance) => {
          instantiateBuild(wasmPromise, imports).then((r) => receiveInstance(r.instance, r.module)).catch(reject);
          return {};
        };
        createMbr(arg).then((M) => { Module = M; resolve(); }, reject);
      });
    }
  } catch (e) {
    const text = String(e && e.message || e);
    if (/out of memory|allocat|enough memory|memory pages/i.test(text)) {
      await fail(t('play.errOomHtml', { message: esc(text) }), { outOfMemory: true });
    } else {
      await fail(t('play.errStartFailed', { message: esc(text) }));
    }
    return;
  }
  timing.buildLoadMs = performance.now() - tb;
  const tStart = performance.now();
  timing.toStartMs = tStart - t0;
  let firstFrame = null;
  let prefetched = null;
  const onFrame = host.onFrame;
  const keys = (cfg.keys || []).slice().sort((a, b) => a.frame - b.frame);
  const watchFightLoad = fightLoading(host, loading);
  host.onFrame = (frame, presented, t, shown) => {
    watchFightLoad(frame);
    if (firstFrame === null) {
      firstFrame = t;
      $('canvas').focus();
      const saveData = navigator.connection && navigator.connection.saveData;
      const pf = params.get('prefetch');
      const shouldPrefetch = pf === '1' || (pf === null && !unattended && !saveData);
      const shouldLookAhead = pf === '1' || pf === 'rules' || (pf === null && !unattended);
      setTimeout(async () => {
        let list = null;
        if (shouldPrefetch || shouldLookAhead) {
          try { list = await loadPrefetchList(); } catch (e) { prefetched = { error: String(e && e.message || e) }; }
        }
        if (list && shouldLookAhead) musicAhead(fs, host, list);
        if (list && shouldPrefetch) {
          try { prefetched = await prefetchNextScreens(fs, host, list); } catch (e) { prefetched = { error: String(e && e.message || e) }; }
          window.mbrPrefetched = prefetched;
        }
      }, 2000);
    }
    while (keys.length && keys[0].frame <= frame) {
      const k = keys.shift();
      window.dispatchEvent(new KeyboardEvent(k.down ? 'keydown' : 'keyup', { code: k.code, bubbles: true, cancelable: true }));
    }
    onFrame(frame, presented, t, shown);
  };
  try {
    const r = Module._mbr_main();
    if (r && typeof r.then === 'function') r.catch(thrown);
  } catch (e) {
    thrown(e);
  }
  await exited;
  loading.away();
  releaseWakeLock();
  if (host.removeKeyboard) host.removeKeyboard();

  // 4. Run finished
  const tEnd = performance.now();
  if (cfg.persist !== false) await fs.flush().catch((e) => stderr.push(`user-area flush failed: ${e.message}`));
  const summary = {
    build: buildName,
    mode,
    userAgent: navigator.userAgent,
    renderer: glRenderer(),
    exitCode,
    stop: host.stop,
    frames: host.frames,
    timing: {
      ...timing,
      firstFrameMs: firstFrame === null ? null : firstFrame - t0,
      firstFrameSinceNavigationMs: firstFrame,
      pageScriptStartMs: t0,
      runMs: tEnd - tStart,
    },
    reads: {
      ...host.stats,
      cache: fs.cache ? { ...fs.cache.stats } : null,
      trimmed: fs.info.trimmed,
      storedBytes: fs.info.storedBytes,
      gapReads: fs.info.gapReads,
      gapReadList: fs.info.gapReadList,
    },
    fibers: Module.mbrFibers ? Module.mbrFibers.switches : 0,
    crossOriginIsolated: self.crossOriginIsolated === true,
    devicePixelRatio: window.devicePixelRatio,
    visibility: document.visibilityState,
    memory: cfg.collect && host.heap ? touchedPages(host.heap.buffer, 0x22000000 /* GUEST_HEAP_HI */) : null,
    audio: audio.summary(),
    display: fullscreen.gameState,
    prefetched,
    language: { asked: language.asked, active: language.active, hidden: language.hidden, error: language.error, tableReads: language.tableReads },
    musicAhead: host.musicAhead || 0,
    readTrace: window.mbrReadTrace,
  };
  const ok = exitCode === 0;
  const quit = !!host.stop && GAME_QUIT.test(host.stop.why);
  if (!unattended && (ok || quit)) showEnding();
  else {
    const why = host.stop ? host.stop.why : 'exit';
    status(() => (ok ? t('play.stopped', { why }) : t('play.stoppedError')), ok ? 'stop' : 'err');
    if (!ok) show('error', t('play.errStoppedHtml', { why: esc(host.stop ? host.stop.why : `exit code ${exitCode}`), stderr: esc(stderr.slice(-25).join('\n')) }));
  }
  window.mbrRun = { summary, stderr, host, Module };

  if (cfg.report) {
    try {
      for (const p of readTree(Module.FS, '/out')) await post(`${cfg.report}${p}`, Module.FS.readFile(p));
      for (const [frame, dataUrl] of Object.entries(host.canvasShots)) {
        const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        await post(`${cfg.report}/out/frames/canvas_${String(frame).padStart(6, '0')}.png`, bytes);
      }
      await post(`${cfg.report}/out/stderr.txt`, `${stderr.join('\n')}\n`, 'text/plain');
      if (host.frameTimes) await post(`${cfg.report}/out/frametimes.json`, JSON.stringify(host.frameTimes), 'application/json');
      await post(`${cfg.report}/__done`, JSON.stringify(summary), 'application/json');
      status(t('play.resultsSent', { status: $('status').textContent }), ok ? 'stop' : 'err');
    } catch (e) {
      show('error', `Sending the results failed: ${esc(e.message)}`);
    }
  }
}

main().catch((e) => { show('error', t('play.errUnexpected', { message: esc(e && e.stack || e) })); });
