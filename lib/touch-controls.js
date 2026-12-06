// Fighting-game multi-touch controls for MELTY BLOOD Act Cadenza Ver.B.
//
// Input path (zero WASM rebuild): each Player 1 / Pause action gets a dedicated key (touchKeys)
// that neither the game nor the player's keyboard bindings use. Touches dispatch KeyboardEvents
// on window, which runtime/host_web.c writes straight into WASM linear memory (HEAPU8[keys + k]).
// The game page binds those keys via touchRuntimeText() (lib/controls-host.js), so touch controls
// keep working even if the user clears or remaps keyboard bindings.
//
// Ergonomics (purpose-built for Act Cadenza Ver.B's 5-button + Dash system):
//   - Left thumb: single PointerEvent capture surface supporting continuous sliding across all
//     8 directions (quarter-circles, half-circles, back-to-block) in either Fixed Arcade D-Pad
//     mode or Floating Virtual Stick mode.
//   - Right thumb: multi-touch hit-tested Act Cadenza cluster featuring all 5 native Melty Blood
//     jewel buttons (A, B, C, D, and full-size violet Q Quick Action) plus dedicated shortcuts:
//       - A+B Dash  (6th round jewel for Ground Dash, Backstep, Instant Air Dash, & Crouch Evade)
//       - A+B+C Heat (optional top bar for Heat / Blood Heat & Circuit Spark while holding Back)
//     Selectable between 'arcade' (official 3x2 curved NAOMI layout: A B C / D Q Dash) and
//     'arc' (2-column staggered big-button arc: B C / A D / Q Dash).
//   - Physical Bluetooth controllers (Gamepad API) automatically hide the touch overlay in
//     'auto' visibility mode while remaining manually toggleable from the Menu drawer.

import {
  current as currentControls, DIK, RESERVED, GAME_KEYS, PAGE_DEFAULT_KEYS, GAME_OTHER_KEYS, PAGE_PAUSE, runtimeAction,
} from './controls-model.js';
import { t } from './i18n.js';

// ---- The touch buttons' own keys
export const TOUCH_ACTIONS = Object.freeze([
  'P1.UP', 'P1.DOWN', 'P1.LEFT', 'P1.RIGHT', 'P1.A', 'P1.B', 'P1.C', 'P1.D', 'P1.Q', 'PAUSE',
]);

// Keys a phone has no use for come first; any other key of the runtime's table follows.
const TOUCH_KEY_ORDER = ['PageUp', 'PageDown', 'Home', 'End', 'Insert', 'Delete',
  'Numpad7', 'Numpad8', 'Numpad9', 'Numpad4', 'Numpad5', 'Numpad6', 'Numpad1', 'Numpad2', 'Numpad3', 'Numpad0',
  'F6', 'F7', 'F8', 'F9', 'F10', 'F1', 'F2', 'F3', 'F4'];

// Never a touch key: the game's own keys or port defaults for either player, keys the page reads
// directly (Enter / Backspace in play.js attachExtraKeys), and browser-reserved keys.
const TOUCH_KEY_NEVER = new Set([
  ...RESERVED, ...Object.keys(GAME_OTHER_KEYS), PAGE_PAUSE, GAME_KEYS.PAUSE,
  ...Object.values(GAME_KEYS[1]), ...Object.values(GAME_KEYS[2]), ...Object.values(PAGE_DEFAULT_KEYS),
  'Enter', 'NumpadEnter', 'Backspace', 'Space', 'Tab', 'AltLeft', 'AltRight',
]);

/**
 * The key of each touch action, { 'P1.A': 'Home', ... }: the first keys of TOUCH_KEY_ORDER that
 * no keyboard binding in the configuration `c` uses.
 */
export function touchKeys(c) {
  const taken = new Set(TOUCH_KEY_NEVER);
  for (const ks of Object.values((c && c.keys) || {})) if (Array.isArray(ks)) for (const k of ks) taken.add(k);
  const free = [...new Set([...TOUCH_KEY_ORDER, ...Object.keys(DIK)])].filter((k) => DIK[k] !== undefined && !taken.has(k));
  const out = {};
  TOUCH_ACTIONS.forEach((action, i) => { if (free[i]) out[action] = free[i]; });
  return out;
}

/**
 * Lines for the runtime's controls text (hle_input.c config_parse; appended to pageRuntimeText
 * by lib/controls-host.js) that bind the touch keys to their actions while preserving each
 * unmodified action's own game key.
 */
export function touchRuntimeText(c) {
  const hex = (code) => `0x${DIK[code].toString(16).padStart(2, '0')}`;
  const userKeys = new Set(Object.values(c.keys).flatMap((ks) => (Array.isArray(ks) ? ks : [])));
  const lines = ['# touch buttons: keys of their own (lib/touch-controls.js)'];
  for (const [action, code] of Object.entries(touchKeys(c))) {
    const rt = runtimeAction(action);
    if (action !== 'PAUSE' && !Object.prototype.hasOwnProperty.call(c.keys, action)
      && !Object.prototype.hasOwnProperty.call(PAGE_DEFAULT_KEYS, action)) {
      const [p, a] = action.split('.');
      const own = GAME_KEYS[p.slice(1)][a];
      if (own && !userKeys.has(own)) lines.push(`key ${rt} ${hex(own)}   # ${action} -> ${own}: the game's key, kept`);
    }
    lines.push(`key ${rt} ${hex(code)}   # ${action} -> ${code}: touch`);
  }
  return lines.join('\n') + '\n';
}

export const TOUCH_STORAGE_KEY = 'mbac.touch.v1';

export const TOUCH_DEFAULTS = Object.freeze({
  mode: 'dpad',       // 'dpad' (fixed sliding 8-way pad) | 'stick' (floating stick)
  layout: 'arc',      // 'arc' (2-col staggered B C / A D / Q Dash) | 'arcade' (3x2 A B C / D Q Dash)
  macros: 'all',      // 'all' (A+B Dash + A+B+C Heat) | 'dash' (A+B Dash only) | 'none' (pure 5-btn)
  scale: 1,           // 0.85 .. 1.25
  opacity: 0.9,       // 0.45 .. 1.0
  haptics: true,      // light vibration pulse where supported (Android)
  visibility: 'auto', // 'auto' | 'on' | 'off'
});

const clamp = (v, lo, hi, def) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);

export function loadTouchPrefs(storage = globalThis.localStorage) {
  let raw = null;
  try { raw = JSON.parse(storage.getItem(TOUCH_STORAGE_KEY) || 'null'); } catch { raw = null; }
  const d = TOUCH_DEFAULTS;
  if (!raw || typeof raw !== 'object') return { ...d };
  return {
    mode: raw.mode === 'stick' ? 'stick' : 'dpad',
    layout: raw.layout === 'arcade' ? 'arcade' : 'arc',
    macros: ['all', 'dash', 'none'].includes(raw.macros) ? raw.macros : d.macros,
    scale: clamp(Number(raw.scale), 0.85, 1.25, d.scale),
    opacity: clamp(Number(raw.opacity), 0.45, 1, d.opacity),
    haptics: typeof raw.haptics === 'boolean' ? raw.haptics : d.haptics,
    visibility: ['auto', 'on', 'off'].includes(raw.visibility) ? raw.visibility : d.visibility,
  };
}

export function saveTouchPrefs(p, storage = globalThis.localStorage) {
  try { storage.setItem(TOUCH_STORAGE_KEY, JSON.stringify(p)); } catch { /* private mode */ }
}

/**
 * Cross-browser touch-device layout detection (phones and tablets, any size).
 * Unattended runs (?run=) always stay on desktop layout.
 */
export function isPhoneLike(vw = window.innerWidth, vh = window.innerHeight, params = new URLSearchParams(location.search)) {
  if (params.get('run')) return false;
  if (params.get('touch') === '1') return true;
  if (params.get('touch') === '0') return false;
  const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
  const coarse = mm('(pointer: coarse)');
  const noHover = mm('(hover: none)');
  const hasTouch = (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
  return coarse || (noHover && hasTouch);
}

const SVG_NS = 'http://www.w3.org/2000/svg';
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

// 8 sectors from Math.round(atan2(dy, dx) / (PI/4)), normalized to 0..7
// 0=E, 1=SE, 2=S, 3=SW, 4=W, 5=NW, 6=N, 7=NE
const SECTOR_DIRS = [
  ['RIGHT'],
  ['DOWN', 'RIGHT'],
  ['DOWN'],
  ['DOWN', 'LEFT'],
  ['LEFT'],
  ['UP', 'LEFT'],
  ['UP'],
  ['UP', 'RIGHT'],
];

const DIR_ACTIONS = ['UP', 'DOWN', 'LEFT', 'RIGHT'];

const ACTION_BITS = Object.freeze({
  'P1.UP': 1 << 0, 'P1.DOWN': 1 << 1, 'P1.LEFT': 1 << 2, 'P1.RIGHT': 1 << 3,
  'P1.A': 1 << 4, 'P1.B': 1 << 5, 'P1.C': 1 << 6, 'P1.D': 1 << 7, 'P1.Q': 1 << 8,
  PAUSE: 1 << 9,
});

/**
 * Mount the multi-touch fighting-game controller into `#touch-layer` (created if absent)
 * and wire it to the game's key bridge (or an external bitmask callback `onState` for pad.html).
 */
export function attachTouchControls({ onPress = null, onState = null } = {}) {
  let prefs = loadTouchPrefs();
  const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
  const pulse = (ms = 8) => {
    if (!prefs.haptics || !canVibrate) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try { navigator.vibrate(ms); } catch { /* ignore */ }
  };

  // ---- Input bridge (reference-counted per key or action bit, supporting multi-action chords)
  const codeRefs = new Map();       // code (or action when onState is set) -> ref count
  const sourceCodes = new Map();    // sourceId (e.g. 'dir:UP', 'ptr:3') -> string[]
  let keysFor = null, keysOf = null;
  let stateMask = 0;
  const resolveCode = (action) => {
    if (onState) return Object.prototype.hasOwnProperty.call(ACTION_BITS, action) ? action : null;
    try {
      const c = currentControls();
      if (!keysFor || c !== keysOf) { keysFor = touchKeys(c); keysOf = c; }
    } catch { if (!keysFor) keysFor = touchKeys(null); }
    return keysFor[action] || null;
  };
  const sendKey = (code, down) => {
    if (!code || onState) return;
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true }));
  };
  const setSource = (sourceId, actions, timeStamp) => {
    const prevCodes = sourceCodes.get(sourceId) || [];
    const nextList = !actions ? [] : (Array.isArray(actions) ? actions : [actions]);
    const nextCodes = [];
    for (const a of nextList) {
      const code = resolveCode(a);
      if (code && !nextCodes.includes(code)) nextCodes.push(code);
    }
    if (prevCodes.length === nextCodes.length && prevCodes.every((c, i) => c === nextCodes[i])) return false;
    for (const prevCode of prevCodes) {
      if (nextCodes.includes(prevCode)) continue;
      const n = (codeRefs.get(prevCode) || 1) - 1;
      if (n <= 0) {
        codeRefs.delete(prevCode);
        if (onState) stateMask &= ~ACTION_BITS[prevCode];
        else sendKey(prevCode, false);
      } else codeRefs.set(prevCode, n);
    }
    if (nextCodes.length) sourceCodes.set(sourceId, nextCodes);
    else sourceCodes.delete(sourceId);
    for (const nextCode of nextCodes) {
      if (prevCodes.includes(nextCode)) continue;
      const prev = codeRefs.get(nextCode) || 0;
      codeRefs.set(nextCode, prev + 1);
      if (prev === 0) {
        if (onState) stateMask |= ACTION_BITS[nextCode];
        else sendKey(nextCode, true);
        if (onPress && Number.isFinite(timeStamp)) onPress(timeStamp);
      }
    }
    if (onState) onState(stateMask, timeStamp);
    return true;
  };

  // ---- DOM structure inside #touch-layer
  let root = document.getElementById('touch-layer');
  if (!root) {
    root = document.createElement('div');
    root.id = 'touch-layer';
    root.dataset.i18nAria = 'play.touchControlsAria';
    root.setAttribute('aria-label', t('play.touchControlsAria'));
    document.body.append(root);
  }
  root.replaceChildren();

  // Left thumb zone: fixed 8-way sliding D-pad + floating stick visuals
  const leftZone = document.createElement('div');
  leftZone.className = 'tc-zone tc-left';

  const dpad = document.createElement('div');
  dpad.className = 'tc-dpad';
  dpad.setAttribute('role', 'group');
  dpad.dataset.i18nAria = 'play.dpadAria';
  dpad.setAttribute('aria-label', t('play.dpadAria'));
  const dpadRing = document.createElement('div');
  dpadRing.className = 'tc-dpad-ring';
  const dirEls = {};
  for (const [id, deg] of [['UP', -90], ['DOWN', 90], ['LEFT', 180], ['RIGHT', 0]]) {
    const arm = document.createElement('span');
    arm.className = `tc-dir tc-dir-${id.toLowerCase()}`;
    const lit = makeArrow(deg); // the pressed look: a glowing copy that only fades in and out
    lit.classList.add('tc-dir-lit');
    arm.append(makeArrow(deg), lit);
    dirEls[id] = arm;
    dpadRing.append(arm);
  }
  const diagEls = {};
  for (const cls of ['nw', 'ne', 'sw', 'se']) {
    const pip = document.createElement('span');
    pip.className = `tc-diag tc-diag-${cls}`;
    diagEls[cls] = pip;
    dpadRing.append(pip);
  }
  const dpadNub = document.createElement('span');
  dpadNub.className = 'tc-dpad-nub';
  dpadRing.append(dpadNub);
  dpad.append(dpadRing);

  const stickBase = document.createElement('div');
  stickBase.className = 'tc-stick-base';
  const stickKnob = document.createElement('div');
  stickKnob.className = 'tc-stick-knob';
  stickBase.append(stickKnob);

  leftZone.append(dpad, stickBase);

  // Right thumb zone: optional A+B+C Heat/Spark bar + Act Cadenza 5-button + Dash jewel cluster
  const rightZone = document.createElement('div');
  rightZone.className = 'tc-zone tc-right';

  const cluster = document.createElement('div');
  cluster.className = 'tc-cluster';

  const macroRow = document.createElement('div');
  macroRow.className = 'tc-macros';
  const macroDefs = [
    { actions: ['P1.A', 'P1.B', 'P1.C'], cls: 'abc', letters: ['A', 'B', 'C'], sub: 'Heat', ariaKey: 'touch.macroHeatAria', group: 'spark' },
  ];
  const padButtons = []; // { el, actions, kind }
  for (const m of macroDefs) {
    const btn = document.createElement('div');
    btn.className = `tc-macro tc-macro-${m.cls}`;
    btn.dataset.action = m.actions.join('+');
    btn.dataset.group = m.group;
    btn.setAttribute('role', 'button');
    btn.dataset.i18nAria = m.ariaKey;
    btn.setAttribute('aria-label', t(m.ariaKey));
    const combo = document.createElement('span');
    combo.className = 'mb-combo';
    combo.setAttribute('aria-hidden', 'true');
    m.letters.forEach((ch, idx) => {
      if (idx) {
        const plus = document.createElement('span');
        plus.className = 'mb-plus';
        plus.textContent = '+';
        combo.append(plus);
      }
      const b = document.createElement('span');
      b.className = `mb-btn ${ch.toLowerCase()}`;
      b.textContent = ch;
      combo.append(b);
    });
    btn.append(combo);
    if (m.sub) {
      const sub = document.createElement('span');
      sub.className = 'tc-macro-sub';
      sub.textContent = m.sub;
      btn.append(sub);
    }
    macroRow.append(btn);
    padButtons.push({ el: btn, actions: m.actions, kind: 'macro' });
  }

  const face = document.createElement('div');
  face.className = 'tc-face';
  const faceDefs = [
    { actions: ['P1.A'], key: 'a', letter: 'A', ariaKey: 'touch.faceAAria' },
    { actions: ['P1.B'], key: 'b', letter: 'B', ariaKey: 'touch.faceBAria' },
    { actions: ['P1.C'], key: 'c', letter: 'C', ariaKey: 'touch.faceCAria' },
    { actions: ['P1.D'], key: 'd', letter: 'D', ariaKey: 'touch.faceDAria' },
    { actions: ['P1.Q'], key: 'q', letter: 'Q', ariaKey: 'touch.faceQAria' },
    { actions: ['P1.A', 'P1.B'], key: 'dash', letter: 'A+B', sub: 'DASH', ariaKey: 'touch.faceDashAria', group: 'dash' },
  ];
  for (const f of faceDefs) {
    const btn = document.createElement('div');
    btn.className = `tc-btn tc-btn-${f.key} mb-btn ${f.key}`;
    btn.dataset.action = f.actions.join('+');
    if (f.group) btn.dataset.group = f.group;
    btn.setAttribute('role', 'button');
    btn.dataset.i18nAria = f.ariaKey;
    btn.setAttribute('aria-label', t(f.ariaKey));
    const span = document.createElement('span');
    span.className = 'tc-btn-letter';
    span.textContent = f.letter;
    btn.append(span);
    if (f.sub) {
      const sub = document.createElement('span');
      sub.className = 'tc-btn-sub';
      sub.textContent = f.sub;
      btn.append(sub);
    }
    face.append(btn);
    padButtons.push({ el: btn, actions: f.actions, kind: 'face' });
  }

  cluster.append(macroRow, face);
  rightZone.append(cluster);
  root.append(leftZone, rightZone);

  // ---- Cached hit-test geometry (avoids layout thrashing mid-touch)
  let geo = null, geoAt = 0;
  const measure = () => {
    const r = dpadRing.getBoundingClientRect();
    const z = leftZone.getBoundingClientRect(); // where a floating stick may be put down
    const g = { ring: { cx: r.left + r.width / 2, cy: r.top + r.height / 2, radius: Math.max(40, Math.min(r.width, r.height) / 2) },
      zone: { left: z.left, top: z.top, right: z.right, bottom: z.bottom, width: z.width, height: z.height }, buttons: [] };
    for (const b of padButtons) {
      if (b.el.offsetParent === null) continue;
      const q = b.el.getBoundingClientRect();
      if (!q.width || !q.height) continue;
      g.buttons.push({ b, left: q.left, right: q.right, top: q.top, bottom: q.bottom,
        cx: q.left + q.width / 2, cy: q.top + q.height / 2, rad: Math.max(q.width, q.height) / 2 + 6 });
    }
    return g;
  };
  // A press never measures: it uses what was measured last. Measuring happens off the press
  // path, a moment after the layout changed and a moment after a thumb was lifted (as a safety
  // net for changes nothing reports), and only while nothing is held, because a held button is
  // drawn smaller. Only a press that arrives before that has happened measures itself.
  let measureTimer = 0;
  const measureSoon = () => {
    clearTimeout(measureTimer);
    measureTimer = setTimeout(() => {
      if (rightPtrs.size || leftPtr !== null) { measureSoon(); return; }
      if (geo && performance.now() - geoAt < 500) return;
      geo = measure(); geoAt = performance.now();
    }, 250);
  };
  const geometry = () => {
    if (!geo) { geo = measure(); geoAt = performance.now(); }
    return geo;
  };
  const layoutChanged = () => { geo = null; measureSoon(); };
  window.addEventListener('resize', layoutChanged);
  window.addEventListener('orientationchange', layoutChanged);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', layoutChanged);
  document.addEventListener('fullscreenchange', layoutChanged);
  document.addEventListener('webkitfullscreenchange', layoutChanged);
  document.addEventListener('visibilitychange', layoutChanged);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(layoutChanged);
    for (const el of [root, leftZone, rightZone, dpad, cluster]) ro.observe(el);
  }
  if (typeof MutationObserver === 'function') {
    const mo = new MutationObserver(layoutChanged);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    mo.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
  }

  // ---- Left thumb continuous 8-way tracking
  let leftPtr = null;
  let stickOrigin = null;
  let activeSector = -1;

  const setDirs = (dirs, timeStamp) => {
    for (const d of DIR_ACTIONS) {
      const on = dirs.includes(d);
      setSource(`dir:${d}`, on ? `P1.${d}` : null, timeStamp);
      dirEls[d].classList.toggle('active', on);
    }
    const diag = dirs.length === 2 ? (
      (dirs.includes('UP') ? 'n' : 's') + (dirs.includes('LEFT') ? 'w' : 'e')
    ) : '';
    for (const cls in diagEls) diagEls[cls].classList.toggle('active', cls === diag);
  };

  const resetLeftVisuals = () => {
    dpadNub.style.transform = '';
    dpadRing.classList.remove('held');
    stickBase.classList.remove('active');
    stickKnob.style.transform = '';
  };

  const updateLeftPointer = (e) => {
    let cx, cy, radius;
    if (prefs.mode === 'stick' && stickOrigin) {
      ({ x: cx, y: cy, radius } = stickOrigin);
    } else {
      ({ cx, cy, radius } = geometry().ring);
    }
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const dist = Math.hypot(dx, dy);
    const dead = radius * (prefs.mode === 'stick' ? 0.2 : 0.22);
    const maxTravel = radius * (prefs.mode === 'stick' ? 0.62 : 0.66);
    const clamped = dist > 0 ? Math.min(dist, maxTravel) / dist : 0;
    const vx = dx * clamped;
    const vy = dy * clamped;

    if (prefs.mode === 'stick') {
      stickKnob.style.transform = `translate3d(${vx.toFixed(1)}px, ${vy.toFixed(1)}px, 0)`;
    } else {
      dpadNub.style.transform = `translate3d(${vx.toFixed(1)}px, ${vy.toFixed(1)}px, 0)`;
    }

    if (dist < dead) {
      if (activeSector !== -1) { activeSector = -1; setDirs([], e.timeStamp); }
      return;
    }
    const sector = ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) % 8) + 8) % 8;
    if (sector !== activeSector) {
      activeSector = sector;
      setDirs(SECTOR_DIRS[sector], e.timeStamp);
      pulse(6);
    }
  };

  const clearLeft = () => {
    leftPtr = null;
    stickOrigin = null;
    activeSector = -1;
    setDirs([], NaN);
    resetLeftVisuals();
    measureSoon();
  };

  leftZone.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (leftPtr !== null) return;
    e.preventDefault();
    leftPtr = e.pointerId;
    try { leftZone.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    if (prefs.mode === 'stick') {
      const zr = geometry().zone;
      const radius = Math.max(46, Math.min(68, Math.min(zr.width, zr.height) * 0.36));
      const pad = radius + 6;
      const x = Math.min(zr.right - pad, Math.max(zr.left + pad, e.clientX));
      const y = Math.min(zr.bottom - pad, Math.max(zr.top + pad, e.clientY));
      stickOrigin = { x, y, radius };
      stickBase.style.left = `${x - zr.left}px`;
      stickBase.style.top = `${y - zr.top}px`;
      stickBase.classList.add('active');
    }
    updateLeftPointer(e);
    if (prefs.mode !== 'stick') dpadRing.classList.add('held');
  });
  leftZone.addEventListener('pointermove', (e) => {
    if (e.pointerId !== leftPtr) return;
    e.preventDefault();
    updateLeftPointer(e);
  });
  const endLeft = (e) => {
    if (e.pointerId !== leftPtr) return;
    e.preventDefault();
    clearLeft();
  };
  leftZone.addEventListener('pointerup', endLeft);
  leftZone.addEventListener('pointercancel', endLeft);
  leftZone.addEventListener('lostpointercapture', endLeft);

  // ---- Right thumb multi-touch hit-testing (supports rolls A->B->C and simultaneous chords)
  const rightPtrs = new Map(); // pointerId -> padButton entry | null

  const syncButtonVisuals = () => {
    const activeEls = new Set(rightPtrs.values());
    for (const b of padButtons) b.el.classList.toggle('active', activeEls.has(b));
  };

  const hitTestRight = (clientX, clientY) => {
    let best = null;
    let bestScore = Infinity;
    for (const q of geometry().buttons) {
      if (q.b.kind === 'face') {
        const d = Math.hypot(clientX - q.cx, clientY - q.cy);
        if (d <= q.rad && d < bestScore) { bestScore = d; best = q.b; }
      } else {
        const pad = 6;
        if (clientX >= q.left - pad && clientX <= q.right + pad && clientY >= q.top - pad && clientY <= q.bottom + pad) {
          const d = Math.hypot(clientX - q.cx, clientY - q.cy);
          if (d < bestScore) { bestScore = d; best = q.b; }
        }
      }
    }
    return best;
  };

  const updateRightPointer = (e, isDown, hit = hitTestRight(e.clientX, e.clientY)) => {
    const prev = rightPtrs.get(e.pointerId) || null;
    if (prev === hit) return;
    if (hit) rightPtrs.set(e.pointerId, hit);
    else rightPtrs.delete(e.pointerId);
    const changed = setSource(`ptr:${e.pointerId}`, hit ? hit.actions : null, e.timeStamp);
    if (hit && (isDown || changed)) pulse(8);
    syncButtonVisuals();
  };

  const endRight = (e) => {
    if (!rightPtrs.has(e.pointerId) && !sourceCodes.has(`ptr:${e.pointerId}`)) return;
    rightPtrs.delete(e.pointerId);
    measureSoon();
    setSource(`ptr:${e.pointerId}`, null, e.timeStamp);
    syncButtonVisuals();
  };

  rightZone.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const hit = hitTestRight(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    try { rightZone.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    updateRightPointer(e, true, hit);
  });
  rightZone.addEventListener('pointermove', (e) => {
    if (!rightPtrs.has(e.pointerId) && !e.buttons) return;
    e.preventDefault();
    updateRightPointer(e, false);
  });
  rightZone.addEventListener('pointerup', (e) => { e.preventDefault(); endRight(e); });
  rightZone.addEventListener('pointercancel', (e) => { e.preventDefault(); endRight(e); });
  rightZone.addEventListener('lostpointercapture', endRight);

  for (const z of [leftZone, rightZone]) {
    z.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // ---- Bluetooth / physical Gamepad auto-hide
  let hasGamepad = false;
  const checkGamepads = () => {
    let connected = false;
    try {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      for (const p of pads) if (p && p.connected) { connected = true; break; }
    } catch { connected = false; }
    if (connected !== hasGamepad) {
      hasGamepad = connected;
      applyVisualPrefs();
    }
  };
  window.addEventListener('gamepadconnected', checkGamepads);
  window.addEventListener('gamepaddisconnected', checkGamepads);

  // ---- Apply preferences to DOM / CSS variables
  const listeners = new Set();
  const applyVisualPrefs = () => {
    layoutChanged();
    root.dataset.mode = prefs.mode;
    root.dataset.layout = prefs.layout;
    root.dataset.macros = prefs.macros;
    root.style.setProperty('--tc-scale', String(prefs.scale));
    root.style.setProperty('--tc-opacity', String(prefs.opacity));
    const autoHidden = prefs.visibility === 'auto' && hasGamepad;
    const hidden = prefs.visibility === 'off' || autoHidden;
    root.classList.toggle('tc-hidden', hidden);
    document.body.classList.toggle('tc-overlay-hidden', hidden);
    if (hidden) releaseAll();
    for (const fn of listeners) fn(prefs, { hasGamepad, hidden });
  };

  const releaseAll = () => {
    clearLeft();
    for (const pid of [...rightPtrs.keys()]) {
      rightPtrs.delete(pid);
      setSource(`ptr:${pid}`, null, NaN);
    }
    for (const id of [...sourceCodes.keys()]) setSource(id, null, NaN);
    syncButtonVisuals();
  };

  // Pause pulse helper: holds Pause for 75 ms (~4 frames) so the game reliably latches it.
  let pauseTimer = 0;
  const triggerPause = (timeStamp) => {
    clearTimeout(pauseTimer);
    pulse(10);
    setSource('hud:pause', 'PAUSE', timeStamp);
    pauseTimer = setTimeout(() => {
      pauseTimer = 0;
      setSource('hud:pause', null, NaN);
    }, 75);
  };

  window.addEventListener('blur', releaseAll);
  window.addEventListener('pagehide', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') releaseAll(); });

  checkGamepads();
  applyVisualPrefs();

  return {
    getPrefs: () => ({ ...prefs }),
    setPrefs(patch) {
      prefs = { ...prefs, ...patch };
      saveTouchPrefs(prefs);
      applyVisualPrefs();
    },
    onChange(fn) {
      listeners.add(fn);
      fn(prefs, { hasGamepad, hidden: root.classList.contains('tc-hidden') });
      return () => listeners.delete(fn);
    },
    hasGamepad: () => hasGamepad,
    canVibrate,
    triggerPause,
    releaseAll,
    root,
  };
}
