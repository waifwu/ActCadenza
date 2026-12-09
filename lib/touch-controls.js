// Fighting-game multi-touch controls for MELTY BLOOD Act Cadenza Ver.B.
//
// Input path (zero WASM rebuild): each Player 1 / Pause action gets a dedicated key (touchKeys)
// that neither the game nor the player's keyboard bindings use. Touches dispatch KeyboardEvents
// on window, which runtime/host_web.c writes straight into WASM linear memory (HEAPU8[keys + k]).
// The game page binds those keys via touchRuntimeText() (lib/controls-host.js), so touch controls
// keep working even if the user clears or remaps keyboard bindings.
//
// Ergonomics (purpose-built for Act Cadenza Ver.B's 5-button + Dash system):
//   - Left thumb: selectable between Fixed Arcade D-Pad (with anti-jump asymmetric sectors &
//     angular hysteresis), 8-Button directional pad (discrete 3x3 keys with recessed jump row and
//     smooth slide-through for 236/214/623/41236), and Floating Virtual Stick.
//   - Right thumb: multi-touch hit-tested Act Cadenza cluster featuring all 5 native Melty Blood
//     jewel buttons (A, B, C, D, and full-size violet Q Quick Action) plus dedicated shortcuts:
//       - A+B Dash  (6th round jewel for Ground Dash, Backstep, Instant Air Dash, & Crouch Evade)
//       - A+B+C Heat (optional top bar for Heat / Blood Heat & Circuit Spark while holding Back)
//     Selectable between 'arc' (2-column staggered big-button arc) and 'arcade' (3x2 NAOMI curve).
//   - Modern Simple Specials (optional on direct phone play): SP (B), EX (C), and AD (Arc Drive)
//     automatically follow the held direction (N: 236, F: 623, B: 214, D: 22) and read live
//     in-game player facing when available so specials stay accurate after cross-ups.
//   - Optional L/R Shoulder triggers (L = A+B Dash, R = D Shield) for landscape index-finger play.
//   - Interactive draggable layout editor with per-orientation saved offsets, safe-area clamping,
//     keyboard arrow & single-pointer nudge support, and screen-reader announcements.
//   - Physical Bluetooth controllers (Gamepad API) automatically hide the touch overlay in
//     'auto' visibility mode while remaining manually toggleable from the Menu drawer.

import {
  current as currentControls, DIK, RESERVED, GAME_KEYS, PAGE_DEFAULT_KEYS, GAME_OTHER_KEYS, PAGE_PAUSE, runtimeAction,
} from './controls-model.js';
import { browserStorage } from './settings-store.js';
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

const defaultOffsets = () => ({
  land: { l: [0, 0], r: [0, 0], s: [0, 0] },
  port: { l: [0, 0], r: [0, 0], s: [0, 0] },
});

export const TOUCH_DEFAULTS = Object.freeze({
  mode: 'dpad',       // 'dpad' (fixed sliding 8-way pad) | '8btn' (discrete 8-way keys) | 'stick' (floating stick)
  layout: 'arc',      // 'arc' (2-col staggered B C / A D / Q Dash) | 'arcade' (3x2 A B C / D Q Dash)
  macros: 'all',      // 'all' (A+B Dash + A+B+C Heat) | 'dash' (A+B Dash only) | 'none' (pure 5-btn)
  specials: 'on',     // 'on' | 'off' (Modern SP / EX / AD bar on direct phone play)
  shoulders: 'off',   // 'off' | 'on' (L: A+B Dash, R: D Shield shoulder triggers)
  scale: 1,           // 0.85 .. 1.25
  opacity: 0.9,       // 0.45 .. 1.0
  haptics: true,      // light vibration pulse where supported (Android)
  visibility: 'auto', // 'auto' | 'on' | 'off'
  offsets: defaultOffsets(),    // where the game page's controls were moved to (layout editor)
  padOffsets: defaultOffsets(), // the same for the phone pad page, whose screen is laid out differently
});

/** The fields of the record that hold moved positions: one for each page that has the editor. */
export const TOUCH_OFFSET_KEYS = Object.freeze(['offsets', 'padOffsets']);

const clamp = (v, lo, hi, def) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);
const sanitizePair = (pair) => (Array.isArray(pair) && pair.length >= 2
  ? [Math.round(clamp(Number(pair[0]), -260, 260, 0)), Math.round(clamp(Number(pair[1]), -260, 260, 0))]
  : [0, 0]);
const sanitizeOffsets = (raw) => {
  const out = defaultOffsets();
  if (!raw || typeof raw !== 'object') return out;
  for (const ori of ['land', 'port']) {
    const src = raw[ori];
    if (!src || typeof src !== 'object') continue;
    for (const g of ['l', 'r', 's']) out[ori][g] = sanitizePair(src[g]);
  }
  return out;
};

export function loadTouchPrefs(storage = browserStorage()) {
  let raw = null;
  try { raw = storage ? JSON.parse(storage.getItem(TOUCH_STORAGE_KEY) || 'null') : null; } catch { raw = null; }
  const d = TOUCH_DEFAULTS;
  if (!raw || typeof raw !== 'object') return { ...d, offsets: defaultOffsets(), padOffsets: defaultOffsets() };
  return {
    mode: ['dpad', '8btn', 'stick'].includes(raw.mode) ? raw.mode : d.mode,
    layout: raw.layout === 'arcade' ? 'arcade' : 'arc',
    macros: ['all', 'dash', 'none'].includes(raw.macros) ? raw.macros : d.macros,
    specials: raw.specials === 'off' ? 'off' : 'on',
    shoulders: raw.shoulders === 'on' ? 'on' : 'off',
    scale: clamp(Number(raw.scale), 0.85, 1.25, d.scale),
    opacity: clamp(Number(raw.opacity), 0.45, 1, d.opacity),
    haptics: typeof raw.haptics === 'boolean' ? raw.haptics : d.haptics,
    visibility: ['auto', 'on', 'off'].includes(raw.visibility) ? raw.visibility : d.visibility,
    offsets: sanitizeOffsets(raw.offsets),
    padOffsets: sanitizeOffsets(raw.padOffsets),
  };
}

export function saveTouchPrefs(p, storage = browserStorage()) {
  if (!storage) return;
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

// ---- Asymmetric fighting-game 8-way directional sector math (anti-accidental-jump + hysteresis)
// Sector indices: 0=E (RIGHT), 1=SE (3), 2=S (DOWN), 3=SW (1), 4=W (LEFT), 5=NW (7), 6=N (UP), 7=NE (9).
export const SECTOR_DIRS = Object.freeze([
  Object.freeze(['RIGHT']),
  Object.freeze(['DOWN', 'RIGHT']),
  Object.freeze(['DOWN']),
  Object.freeze(['DOWN', 'LEFT']),
  Object.freeze(['LEFT']),
  Object.freeze(['UP', 'LEFT']),
  Object.freeze(['UP']),
  Object.freeze(['UP', 'RIGHT']),
]);

// Nominal sector spans in screen degrees [0, 360), where 0=RIGHT, 90=DOWN, 180=LEFT, 270=UP:
//   0 (RIGHT):      326..20  (54 deg, biased +14 deg upward to stop accidental forward jumps)
//   1 (DOWN+RIGHT):  20..68  (48 deg, generous QCF/DP/low-forward diagonal)
//   2 (DOWN):        68..112 (44 deg)
//   3 (DOWN+LEFT):  112..160 (48 deg, generous crouch-block)
//   4 (LEFT):       160..214 (54 deg, biased +14 deg upward to stop accidental back jumps)
//   5 (UP+LEFT):    214..252 (38 deg, deliberate back-jump only)
//   6 (UP):         252..288 (36 deg)
//   7 (UP+RIGHT):   288..326 (38 deg, deliberate forward-jump only)
const SECTOR_CENTER = [353, 44, 90, 136, 187, 233, 270, 307];
const SECTOR_HALF = [27, 24, 22, 24, 27, 19, 18, 19];
const HYSTERESIS_DEG = 7;

function angDist(a, b) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/**
 * Pure fighting-game sector resolver with anti-jump asymmetric cones and angular + deadzone hysteresis.
 * Returns -1 (neutral) or 0..7 indexing SECTOR_DIRS.
 */
export function sectorForDelta(dx, dy, prevSector = -1, deadzone = 16) {
  const dist = Math.hypot(dx, dy);
  const exitDead = prevSector >= 0 ? deadzone * 0.78 : deadzone;
  if (dist < exitDead) return -1;
  const deg = ((Math.atan2(dy, dx) * 180 / Math.PI) % 360 + 360) % 360;
  if (prevSector >= 0 && prevSector < 8) {
    if (angDist(deg, SECTOR_CENTER[prevSector]) <= SECTOR_HALF[prevSector] + HYSTERESIS_DEG) {
      return prevSector;
    }
  }
  for (let i = 0; i < 8; i++) {
    if (angDist(deg, SECTOR_CENTER[i]) <= SECTOR_HALF[i]) return i;
  }
  return 0;
}

/**
 * Resolve a Modern-style simple special input (SP / EX / AD / Bunker) into clean timed motion steps
 * for Act Cadenza Ver.B. Each step is [actionList, durationMs] (~2 frames per direction step).
 */
export function chooseModernMotion(heldDirs = [], facingRight = true, variant = 'sp') {
  const STEP_MS = 34;
  const HIT_MS = 72;
  const F = facingRight ? 'P1.RIGHT' : 'P1.LEFT';
  const B = facingRight ? 'P1.LEFT' : 'P1.RIGHT';
  const D = 'P1.DOWN';
  if (variant === 'ad') {
    return {
      kind: 'arcdrive',
      steps: [[[B], STEP_MS], [[D, B], STEP_MS], [[D], STEP_MS], [[D, F], STEP_MS], [[F], STEP_MS], [[F, 'P1.C'], 82]],
    };
  }
  if (variant === 'bunker') {
    return {
      kind: 'bunker',
      steps: [[[D], STEP_MS], [[D, B], STEP_MS], [[B], STEP_MS], [[B, 'P1.D'], HIT_MS]],
    };
  }
  const K = variant === 'ex' ? 'P1.C' : 'P1.B';
  const fDir = facingRight ? 'RIGHT' : 'LEFT';
  const bDir = facingRight ? 'LEFT' : 'RIGHT';
  if (heldDirs.includes('DOWN')) {
    return { kind: 'dd', steps: [[[D], 36], [[], 36], [[D, K], HIT_MS]] };
  }
  if (heldDirs.includes(fDir)) {
    return { kind: 'dp', steps: [[[F], STEP_MS], [[D], STEP_MS], [[D, F], STEP_MS], [[D, F, K], HIT_MS]] };
  }
  if (heldDirs.includes(bDir)) {
    return { kind: 'qcb', steps: [[[D], STEP_MS], [[D, B], STEP_MS], [[B], STEP_MS], [[B, K], HIT_MS]] };
  }
  return { kind: 'qcf', steps: [[[D], STEP_MS], [[D, F], STEP_MS], [[F], STEP_MS], [[F, K], HIT_MS]] };
}

/**
 * How many game frames a motion step of `ms` lasts (the game runs at 60 frames a second and
 * reads the keys once a frame): 34 ms is 2 frames, 72 ms is 4, 82 ms is 5. Never less than one.
 */
export function motionFrames(ms) {
  return Math.max(1, Math.round(ms * 60 / 1000));
}

/**
 * Clamp a group's [dx, dy] offset so its un-offset baseRect stays inside viewportRect minus insets.
 */
export function clampOffset(dx, dy, baseRect, viewportRect, insets = { top: 48, right: 4, bottom: 4, left: 4 }) {
  const minX = viewportRect.left + insets.left - baseRect.left;
  const maxX = viewportRect.right - insets.right - baseRect.right;
  const minY = viewportRect.top + insets.top - baseRect.top;
  const maxY = viewportRect.bottom - insets.bottom - baseRect.bottom;
  const loX = Math.min(minX, maxX), hiX = Math.max(minX, maxX);
  const loY = Math.min(minY, maxY), hiY = Math.max(minY, maxY);
  return [
    Math.round(Math.min(hiX, Math.max(loX, dx))),
    Math.round(Math.min(hiY, Math.max(loY, dy))),
  ];
}

/**
 * Safari double-tap & two-finger pinch-zoom guard shared by play.js and pad.js.
 * Claims touchstart on active control surfaces and blocks pinch/gesture events while not zoomed;
 * if the user manages to zoom anyway (visualViewport.scale > 1.03), steps aside and shows `noteEl`
 * so pinching back out still works.
 *
 * `enabled` says whether the page is one the guard applies to at all (the game page: only its
 * phone layout). `active` says whether a pinch is refused right now: it is false while a menu or
 * the layout editor is open, where a pinch is let through. The zoom itself is followed in both
 * cases, so a zoom made while a menu was open is still known, and can be undone, once it closes.
 */
export function attachZoomGuard({
  noteEl = null,
  ownSelector = '.tc-zone, .tc-specials, .tc-shoulders',
  enabled = () => true,
  active = () => true,
  onZoom = null,
} = {}) {
  const vv = window.visualViewport;
  const root = document.documentElement;
  let zoomed = false;
  const sync = () => {
    const now = !!vv && vv.scale > 1.03 && enabled();
    if (noteEl) {
      if (now) noteEl.style.transform = `translate(${vv.offsetLeft}px, ${vv.offsetTop}px) scale(${1 / vv.scale})`;
      else noteEl.style.transform = '';
      noteEl.hidden = !now;
    }
    if (now === zoomed) return;
    zoomed = now;
    root.classList.toggle('mb-zoomed', zoomed);
    root.classList.toggle('pad-zoomed', zoomed);
    if (zoomed && onZoom) onZoom(true);
  };
  if (vv) {
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
  }
  window.addEventListener('pageshow', sync);

  const ownTouch = (target) => {
    const el = target instanceof Element ? target : target && target.parentElement;
    return !!el && !!el.closest(ownSelector);
  };
  const opts = { capture: true, passive: false };
  const refusing = () => !zoomed && enabled() && active();
  document.addEventListener('touchstart', (e) => {
    if (refusing() && e.cancelable && ownTouch(e.target)) e.preventDefault();
  }, opts);
  document.addEventListener('touchmove', (e) => {
    if (refusing() && e.cancelable && e.touches.length > 1) e.preventDefault();
  }, opts);
  for (const type of ['gesturestart', 'gesturechange']) {
    document.addEventListener(type, (e) => {
      if (refusing() && e.cancelable) e.preventDefault();
    }, opts);
  }
  sync();
  return { sync, isZoomed: () => zoomed };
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

const DIR_ACTIONS = ['UP', 'DOWN', 'LEFT', 'RIGHT'];

const ACTION_BITS = Object.freeze({
  'P1.UP': 1 << 0, 'P1.DOWN': 1 << 1, 'P1.LEFT': 1 << 2, 'P1.RIGHT': 1 << 3,
  'P1.A': 1 << 4, 'P1.B': 1 << 5, 'P1.C': 1 << 6, 'P1.D': 1 << 7, 'P1.Q': 1 << 8,
  PAUSE: 1 << 9,
});

// 8-Btn directional keypad cells in 3x3 reading order
const PAD8_CELLS = [
  { sector: 5, cls: 'nw jump', deg: -135 },
  { sector: 6, cls: 'n jump', deg: -90 },
  { sector: 7, cls: 'ne jump', deg: -45 },
  { sector: 4, cls: 'w card', deg: 180 },
  { sector: -1, cls: 'c', deg: null },
  { sector: 0, cls: 'e card', deg: 0 },
  { sector: 3, cls: 'sw diag', deg: 135 },
  { sector: 2, cls: 's card', deg: 90 },
  { sector: 1, cls: 'se diag', deg: 45 },
];

/**
 * Mount the multi-touch fighting-game controller into `#touch-layer` (created if absent)
 * and wire it to the game's key bridge (or an external bitmask callback `onState` for pad.html).
 */
export function attachTouchControls({
  onPress = null,
  onState = null,
  enableModernSpecials = false,
  getFacing = null,
  onEditChange = null,
  offsetsKey = 'offsets',
} = {}) {
  let prefs = loadTouchPrefs();
  // This page's moved positions. The other page's are carried along untouched, and read again
  // just before a save, so that this page never writes an old copy over what the other one saved.
  const OFFS = TOUCH_OFFSET_KEYS.includes(offsetsKey) ? offsetsKey : 'offsets';
  const persist = () => {
    const stored = loadTouchPrefs();
    for (const k of TOUCH_OFFSET_KEYS) if (k !== OFFS) prefs[k] = stored[k];
    saveTouchPrefs(prefs);
  };
  const canVibrate = typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
  const pulse = (ms = 8) => {
    if (!prefs.haptics || !canVibrate) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try { navigator.vibrate(ms); } catch { /* ignore */ }
  };

  // ---- Input bridge (reference-counted per key or action bit, supporting multi-action chords)
  const codeRefs = new Map();       // code (or action when onState is set) -> ref count
  const sourceCodes = new Map();    // sourceId (e.g. 'dir:UP', 'ptr:3', 'macro', 'sh:4') -> string[]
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

  // Visually-hidden live region included on mount so screen readers announce layout editor moves.
  const srLive = document.createElement('div');
  srLive.className = 'visually-hidden';
  srLive.setAttribute('aria-live', 'polite');
  let srTimer = 0, srSetTimer = 0;
  const announce = (msg) => {
    clearTimeout(srTimer);
    clearTimeout(srSetTimer);
    srLive.textContent = '';
    srSetTimer = setTimeout(() => { srLive.textContent = msg; }, 20);
    srTimer = setTimeout(() => { srLive.textContent = ''; }, 1400);
  };

  // Helper to attach a dedicated accessible drag handle to a movable control container.
  const makeDragHandle = (group, ariaKey) => {
    const h = document.createElement('button');
    h.type = 'button';
    h.className = 'tc-drag-handle';
    h.dataset.dragGroup = group;
    h.dataset.i18nAria = ariaKey;
    h.setAttribute('aria-label', t(ariaKey));
    h.setAttribute('aria-pressed', 'false');
    h.hidden = true;
    const badge = document.createElement('span');
    badge.className = 'tc-drag-badge';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = '✥';
    h.append(badge);
    return h;
  };

  // ---- Left thumb zone: fixed 8-way sliding D-pad + 8-Button pad + floating stick visuals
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
  const leftHandleDpad = makeDragHandle('l', 'touch.dragLeftAria');
  dpad.append(dpadRing, leftHandleDpad);

  // 8-Button directional pad (discrete 3x3 keys with recessed jump row + smooth slide-through)
  const pad8 = document.createElement('div');
  pad8.className = 'tc-8pad';
  pad8.setAttribute('role', 'group');
  pad8.dataset.i18nAria = 'touch.pad8Aria';
  pad8.setAttribute('aria-label', t('touch.pad8Aria'));
  const pad8Grid = document.createElement('div');
  pad8Grid.className = 'tc-8pad-grid';
  const pad8Cells = []; // { el, sector }
  const pad8BySector = new Map();
  for (const c of PAD8_CELLS) {
    const cell = document.createElement('span');
    cell.className = `tc-8key ${c.cls.split(' ').map((k) => `tc-8-${k}`).join(' ')}`;
    cell.dataset.sector = String(c.sector);
    if (c.deg !== null) {
      const lit = makeArrow(c.deg);
      lit.classList.add('tc-8-lit');
      cell.append(makeArrow(c.deg), lit);
    } else {
      const dot = document.createElement('span');
      dot.className = 'tc-8-dot';
      cell.append(dot);
    }
    pad8Grid.append(cell);
    pad8Cells.push({ el: cell, sector: c.sector });
    pad8BySector.set(c.sector, cell);
  }
  const leftHandle8 = makeDragHandle('l', 'touch.dragLeftAria');
  pad8.append(pad8Grid, leftHandle8);

  const stickBase = document.createElement('div');
  stickBase.className = 'tc-stick-base';
  const stickKnob = document.createElement('div');
  stickKnob.className = 'tc-stick-knob';
  stickBase.append(stickKnob);

  leftZone.append(dpad, pad8, stickBase);

  // ---- Optional L/R Shoulder triggers (independent multi-touch siblings of left/right zones)
  const shouldersBar = document.createElement('div');
  shouldersBar.className = 'tc-shoulders';
  const shoulderDefs = [
    { id: 'l', tag: 'L', sub: 'A+B', actions: ['P1.A', 'P1.B'], ariaKey: 'touch.shoulderLAria' },
    { id: 'r', tag: 'R', sub: 'D', actions: ['P1.D'], ariaKey: 'touch.shoulderRAria' },
  ];
  const shoulderPtrs = new Map(); // pointerId -> btn el
  const ptrKinds = new Map(); // pointerId -> pointerType, for each pointer the pad or a button holds
  const shoulderBtns = [];
  const syncShoulderVisuals = () => {
    const active = new Set(shoulderPtrs.values());
    for (const b of shoulderBtns) b.classList.toggle('active', active.has(b));
  };
  for (const s of shoulderDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tc-shoulder tc-shoulder-${s.id}`;
    btn.dataset.action = s.actions.join('+');
    btn.dataset.i18nAria = s.ariaKey;
    btn.setAttribute('aria-label', t(s.ariaKey));
    const tag = document.createElement('span');
    tag.className = 'tc-sh-tag';
    tag.textContent = s.tag;
    const sub = document.createElement('span');
    sub.className = 'tc-sh-sub';
    sub.textContent = s.sub;
    btn.append(tag, sub);
    btn.addEventListener('pointerdown', (e) => {
      if (editMode) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      shoulderPtrs.set(e.pointerId, btn);
      ptrKinds.set(e.pointerId, e.pointerType);
      setSource(`sh:${e.pointerId}`, s.actions, e.timeStamp);
      pulse(8);
      syncShoulderVisuals();
    });
    const endSh = (e) => {
      if (!shoulderPtrs.has(e.pointerId)) return;
      shoulderPtrs.delete(e.pointerId);
      ptrKinds.delete(e.pointerId);
      setSource(`sh:${e.pointerId}`, null, e.timeStamp);
      syncShoulderVisuals();
    };
    btn.addEventListener('pointerup', endSh);
    btn.addEventListener('pointercancel', endSh);
    btn.addEventListener('lostpointercapture', endSh);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    shouldersBar.append(btn);
    shoulderBtns.push(btn);
  }

  // ---- Optional Modern Special Strip (SP / EX / AD) for direct phone play
  let specialsBar = null;
  let specialsHandle = null;
  let facingPip = null;
  let macroRunId = 0;
  let macroTimers = [];
  let macroFrames = null;   // a motion stepped by game frames: { run, steps, i, left }
  let macroWatch = 0;
  let lastFrame = -1, lastFrameAt = -Infinity; // the game frame the page last reported, and when
  let macroOverride = false;
  let activeMacroBtn = null;
  let lastHorizFacing = true; // true = right, false = left
  let lastShownFacing = null;

  const resolveFacingRight = () => {
    if (typeof getFacing === 'function') {
      const f = getFacing();
      if (f === 'right') return true;
      if (f === 'left') return false;
    }
    return lastHorizFacing;
  };

  const syncFacingIndicator = () => {
    if (!facingPip) return;
    const right = resolveFacingRight();
    if (right === lastShownFacing) return;
    lastShownFacing = right;
    facingPip.dataset.facing = right ? 'right' : 'left';
    facingPip.title = t(right ? 'touch.facingRight' : 'touch.facingLeft');
    facingPip.setAttribute('aria-label', t(right ? 'touch.facingRight' : 'touch.facingLeft'));
  };

  if (enableModernSpecials) {
    specialsBar = document.createElement('div');
    specialsBar.className = 'tc-specials';
    specialsBar.setAttribute('role', 'group');
    specialsBar.dataset.i18nAria = 'touch.specialsAria';
    specialsBar.setAttribute('aria-label', t('touch.specialsAria'));

    facingPip = document.createElement('span');
    facingPip.className = 'tc-sp-facing';
    facingPip.append(makeArrow(0));
    specialsBar.append(facingPip);

    const spDefs = [
      { id: 'sp', label: 'SP', cls: 'tc-sp-b', ariaKey: 'touch.spAria' },
      { id: 'ex', label: 'EX', cls: 'tc-sp-ex', ariaKey: 'touch.exAria' },
      { id: 'ad', label: 'AD', cls: 'tc-sp-ad', ariaKey: 'touch.adAria' },
    ];
    for (const sp of spDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tc-sp-btn ${sp.cls}`;
      btn.dataset.special = sp.id;
      btn.dataset.i18nAria = sp.ariaKey;
      btn.setAttribute('aria-label', t(sp.ariaKey));
      btn.textContent = sp.label;
      btn.addEventListener('pointerdown', (e) => {
        if (editMode) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        runModernMotion(btn, sp.id, e.timeStamp);
      });
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      specialsBar.append(btn);
    }
    specialsHandle = makeDragHandle('s', 'touch.dragSpecialsAria');
    specialsBar.append(specialsHandle);
    syncFacingIndicator();
    if (typeof getFacing === 'function') {
      setInterval(() => {
        if (prefs.specials === 'on' && !root.classList.contains('tc-hidden')) syncFacingIndicator();
      }, 300);
    }
  }

  // ---- Right thumb zone: optional A+B+C Heat/Spark bar + Act Cadenza 5-button + Dash jewel cluster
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

  const rightHandle = makeDragHandle('r', 'touch.dragRightAria');
  cluster.append(macroRow, face, rightHandle);
  rightZone.append(cluster);

  // ---- Interactive layout editor toolbar (hidden until edit mode is opened)
  const editBar = document.createElement('div');
  editBar.className = 'tc-edit-bar';
  editBar.setAttribute('role', 'toolbar');
  editBar.dataset.i18nAria = 'touch.editToolbarAria';
  editBar.setAttribute('aria-label', t('touch.editToolbarAria'));
  editBar.hidden = true;

  const editTitle = document.createElement('span');
  editTitle.className = 'tc-edit-title';
  editTitle.dataset.i18n = 'touch.editTitle';
  editTitle.textContent = t('touch.editTitle');

  const editNudge = document.createElement('div');
  editNudge.className = 'tc-edit-nudge';
  const nudgeDefs = [
    { dx: -12, dy: 0, sym: '◀', dirKey: 'touch.movedLeft', ariaKey: 'touch.editNudgeLeft' },
    { dx: 0, dy: -12, sym: '▲', dirKey: 'touch.movedUp', ariaKey: 'touch.editNudgeUp' },
    { dx: 0, dy: 12, sym: '▼', dirKey: 'touch.movedDown', ariaKey: 'touch.editNudgeDown' },
    { dx: 12, dy: 0, sym: '▶', dirKey: 'touch.movedRight', ariaKey: 'touch.editNudgeRight' },
  ];
  for (const n of nudgeDefs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tc-edit-btn tc-edit-arrow';
    b.dataset.i18nAria = n.ariaKey;
    b.setAttribute('aria-label', t(n.ariaKey));
    b.textContent = n.sym;
    b.addEventListener('click', () => {
      nudgeGroup(selectedGroup, n.dx, n.dy, n.dirKey);
    });
    editNudge.append(b);
  }

  const editActions = document.createElement('div');
  editActions.className = 'tc-edit-actions';
  const editResetBtn = document.createElement('button');
  editResetBtn.type = 'button';
  editResetBtn.className = 'tc-edit-btn secondary';
  editResetBtn.dataset.i18n = 'touch.editReset';
  editResetBtn.textContent = t('touch.editReset');
  const editDoneBtn = document.createElement('button');
  editDoneBtn.type = 'button';
  editDoneBtn.className = 'tc-edit-btn primary';
  editDoneBtn.dataset.i18n = 'touch.editDone';
  editDoneBtn.textContent = t('touch.editDone');
  editActions.append(editResetBtn, editDoneBtn);

  editBar.append(editTitle, editNudge, editActions);

  root.append(srLive, shouldersBar);
  if (specialsBar) root.append(specialsBar);
  root.append(leftZone, rightZone, editBar);

  // ---- Orientation & per-orientation layout offsets
  let editMode = false;
  let selectedGroup = 'l';

  const oriKey = () => {
    if (document.body.classList.contains('mobile-portrait')) return 'port';
    if (document.body.classList.contains('mobile-landscape')) return 'land';
    return window.innerWidth >= window.innerHeight ? 'land' : 'port';
  };

  const groupElement = (group) => {
    if (group === 'l') return prefs.mode === '8btn' ? pad8 : (prefs.mode === 'dpad' ? dpad : null);
    if (group === 'r') return cluster;
    if (group === 's') return specialsBar;
    return null;
  };
  const groupName = (group) => t(group === 'l' ? 'touch.groupLeft' : (group === 'r' ? 'touch.groupRight' : 'touch.groupSpecials'));

  // A stored position is where the player put a group; what is shown is that position brought
  // back on screen where it does not fit the screen as it is now (a position saved at another
  // size, a pad of another kind or size, the address bar taking room). Only the player moving a
  // group (or Reset) changes what is stored, so a screen that is short for a while does not cost
  // a position, and a stored one is fitted as soon as the controls are first laid out.
  let shown = { l: [0, 0], r: [0, 0], s: [0, 0] };
  let shownOri = '';
  const paintOffsets = () => {
    root.style.setProperty('--tc-lx', `${shown.l[0]}px`);
    root.style.setProperty('--tc-ly', `${shown.l[1]}px`);
    root.style.setProperty('--tc-rx', `${shown.r[0]}px`);
    root.style.setProperty('--tc-ry', `${shown.r[1]}px`);
    root.style.setProperty('--tc-sx', `${shown.s[0]}px`);
    root.style.setProperty('--tc-sy', `${shown.s[1]}px`);
  };
  const showStored = () => {
    const o = prefs[OFFS][oriKey()];
    shown = { l: [...o.l], r: [...o.r], s: [...o.s] };
    shownOri = oriKey();
    paintOffsets();
  };
  const fitOffsets = () => {
    if (shownOri !== oriKey()) showStored();
    if (!layerShown()) return;
    const o = prefs[OFFS][oriKey()];
    const vp = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    let changed = false;
    for (const g of ['l', 'r', 's']) {
      const el = groupElement(g);
      let next = o[g];
      if (el && el.offsetParent !== null) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height) {
          const [sx, sy] = shown[g];
          const baseRect = { left: r.left - sx, right: r.right - sx, top: r.top - sy, bottom: r.bottom - sy };
          next = clampOffset(o[g][0], o[g][1], baseRect, vp, { top: 48, right: 4, bottom: 4, left: 4 });
        }
      }
      if (next[0] !== shown[g][0] || next[1] !== shown[g][1]) {
        shown[g] = [next[0], next[1]];
        changed = true;
      }
    }
    if (changed) { paintOffsets(); geo = null; }
  };

  // Portrait on the game page: the SP / EX / AD strip has a row of its own above the two thumb
  // zones while the buttons still fit under it. On a short screen they do not, and the strip
  // goes above the direction pad instead (the left half), so the buttons keep the whole height.
  const placeSpecials = () => {
    if (!specialsBar) return;
    let place = 'row';
    const stripH = specialsBar.offsetHeight;
    const clusterH = cluster.offsetHeight;
    if (stripH && clusterH && document.body.classList.contains('mobile-portrait')) {
      const cs = getComputedStyle(root);
      const gap = parseFloat(cs.rowGap) || 0;
      const inner = root.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
      const shouldersH = shouldersBar.offsetHeight ? shouldersBar.offsetHeight + gap : 0;
      const under = inner - shouldersH - stripH - gap; // what a row of its own leaves for the zones
      const beside = root.dataset.specialsPlace === 'side';
      if (clusterH * prefs.scale > under - (beside ? 4 : 0)) place = 'side'; // 4: not back and forth at the limit
    }
    if (root.dataset.specialsPlace !== place) root.dataset.specialsPlace = place;
    fitSpecials();
  };

  // Landscape on the game page: the strip is as wide as the room beside the picture, and its
  // three buttons do not get narrower than a thumb needs. Where that room is too narrow for
  // them in one row (a notch takes part of it, or the screen is nearly as tall as it is wide)
  // they must not stick out over the picture:
  //   'row'    they fit as they are;
  //   'wrap'   two rows, the buttons at their full size, while there is height for it above
  //            the direction pad (there usually is: the strip is the only thing between the
  //            top buttons and the pad);
  //   'shrink' one row, made smaller as a whole: only a little is missing, or no height.
  const fitSpecials = () => {
    if (!specialsBar) return;
    const set = (fit, scale = 1) => {
      if (root.dataset.specialsFit !== fit) root.dataset.specialsFit = fit;
      root.style.setProperty('--tc-sp-fit', String(scale));
    };
    set('row');
    if (!document.body.classList.contains('mobile-landscape')) return;
    const room = specialsBar.offsetWidth;
    if (!room) return;
    const need = specialsBar.scrollWidth + (room - specialsBar.clientWidth); // with the buttons that stick out
    if (need <= room + 1) return;
    if (room / need < 0.9) {
      set('wrap');
      const pad = groupElement('l');
      let height = Infinity;
      if (pad && pad.offsetParent !== null) {
        const top = specialsBar.getBoundingClientRect().top - shown.s[1];
        height = pad.getBoundingClientRect().top - shown.l[1] - top - 6;
      }
      if (specialsBar.offsetHeight <= height && specialsBar.scrollWidth <= specialsBar.clientWidth + 1) return;
    }
    set('shrink'); // its own width now: every button at its smallest
    const own = specialsBar.offsetWidth;
    set('shrink', own > room ? (room / own).toFixed(3) : 1);
  };

  const moveGroup = (group, nextDx, nextDy, save = false) => {
    const el = groupElement(group);
    if (!el || el.offsetParent === null) return false;
    if (shownOri !== oriKey()) showStored();
    const ori = oriKey();
    const [curX, curY] = shown[group];
    const r = el.getBoundingClientRect();
    const baseRect = { left: r.left - curX, right: r.right - curX, top: r.top - curY, bottom: r.bottom - curY };
    const vp = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    // While the editor is open nothing is moved under (or over) its bar, where Done is.
    const top = editMode ? Math.max(48, Math.round(editBar.getBoundingClientRect().bottom) + 4) : 48;
    const [nx, ny] = clampOffset(nextDx, nextDy, baseRect, vp, { top, right: 4, bottom: 4, left: 4 });
    prefs[OFFS][ori][group] = [nx, ny];
    shown[group] = [nx, ny];
    paintOffsets();
    if (save) persist();
    return nx !== curX || ny !== curY;
  };

  const selectGroup = (group) => {
    selectedGroup = group;
    for (const h of dragHandles) {
      const sel = h.dataset.dragGroup === group;
      h.setAttribute('aria-pressed', String(sel));
      h.classList.toggle('selected', sel);
    }
  };

  const nudgeGroup = (group, dx, dy, dirKey) => {
    if (shownOri !== oriKey()) showStored();
    const [curX, curY] = shown[group];
    if (moveGroup(group, curX + dx, curY + dy, true)) {
      announce(t(dirKey, { name: groupName(group) }));
    }
  };

  const dragHandles = [leftHandleDpad, leftHandle8, rightHandle, ...(specialsHandle ? [specialsHandle] : [])];
  for (const handle of dragHandles) {
    let startX = 0, startY = 0, origDx = 0, origDy = 0, moved = false;
    const group = handle.dataset.dragGroup;
    handle.addEventListener('pointerdown', (e) => {
      if (!editMode) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      selectGroup(group);
      if (shownOri !== oriKey()) showStored();
      const [ox, oy] = shown[group]; // from where it is on screen
      startX = e.clientX;
      startY = e.clientY;
      origDx = ox;
      origDy = oy;
      moved = false;
      try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    handle.addEventListener('pointermove', (e) => {
      if (!editMode || !handle.hasPointerCapture(e.pointerId)) return;
      e.preventDefault();
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) >= 4) {
        moved = true;
        handle.classList.add('dragging');
      }
      if (moved) moveGroup(group, origDx + dx, origDy + dy, false);
    });
    const finishDrag = () => {
      if (!handle.classList.contains('dragging') && !moved) return;
      handle.classList.remove('dragging');
      if (moved) {
        moved = false;
        persist();
        announce(t('touch.movedPos', { name: groupName(group) }));
      }
    };
    handle.addEventListener('pointerup', finishDrag);
    handle.addEventListener('pointercancel', finishDrag);
    handle.addEventListener('lostpointercapture', finishDrag);
    handle.addEventListener('keydown', (e) => {
      if (!editMode) return;
      if (e.key === 'Escape') { e.preventDefault(); setEditMode(false); return; }
      const step = 15;
      if (e.key === 'ArrowLeft') { e.preventDefault(); selectGroup(group); nudgeGroup(group, -step, 0, 'touch.movedLeft'); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); selectGroup(group); nudgeGroup(group, step, 0, 'touch.movedRight'); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); selectGroup(group); nudgeGroup(group, 0, -step, 'touch.movedUp'); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); selectGroup(group); nudgeGroup(group, 0, step, 'touch.movedDown'); }
    });
  }

  const resetOffsets = () => {
    const ori = oriKey();
    prefs[OFFS][ori] = { l: [0, 0], r: [0, 0], s: [0, 0] };
    showStored();
    persist();
    layoutChanged();
    announce(t('touch.layoutReset'));
  };

  // Whether the controls are on screen at all. The editor's bar (with Done) is part of this
  // layer, so with the layer not drawn (pad switched off, a controller connected, the desktop
  // layout, the ending) the editor must not open: there would be no way out of it.
  const layerShown = () => root.getClientRects().length > 0;

  const setEditMode = (on) => {
    const next = !!on;
    if (next === editMode) return editMode;
    if (next && !layerShown()) return false;
    editMode = next;
    releaseAll();
    root.classList.toggle('tc-editing', editMode);
    document.body.classList.toggle('tc-editing-layout', editMode);
    editBar.hidden = !editMode;
    for (const h of dragHandles) h.hidden = !editMode;
    if (editMode) {
      selectGroup(prefs.mode === 'stick' ? 'r' : 'l');
      fitSoon();
    } else {
      persist();
      layoutChanged();
    }
    if (onEditChange) onEditChange(editMode);
    return editMode;
  };

  editResetBtn.addEventListener('click', resetOffsets);
  editDoneBtn.addEventListener('click', () => setEditMode(false));

  // ---- Cached hit-test geometry (avoids layout thrashing mid-touch)
  let geo = null, geoAt = 0;
  const measure = () => {
    const r = dpadRing.getBoundingClientRect();
    const z = leftZone.getBoundingClientRect(); // where a floating stick may be put down
    const p8r = pad8Grid.getBoundingClientRect();
    const g = {
      ring: { cx: r.left + r.width / 2, cy: r.top + r.height / 2, radius: Math.max(40, Math.min(r.width, r.height) / 2) },
      zone: { left: z.left, top: z.top, right: z.right, bottom: z.bottom, width: z.width, height: z.height },
      pad8Rect: { left: p8r.left, right: p8r.right, top: p8r.top, bottom: p8r.bottom, width: p8r.width, height: p8r.height },
      pad8Cells: [],
      buttons: [],
    };
    if (p8r.width && p8r.height) {
      for (const c of pad8Cells) {
        const q = c.el.getBoundingClientRect();
        if (!q.width || !q.height) continue;
        g.pad8Cells.push({ sector: c.sector, left: q.left, right: q.right, top: q.top, bottom: q.bottom,
          cx: q.left + q.width / 2, cy: q.top + q.height / 2 });
      }
    }
    for (const b of padButtons) {
      if (b.el.offsetParent === null) continue;
      const q = b.el.getBoundingClientRect();
      if (!q.width || !q.height) continue;
      g.buttons.push({ b, left: q.left, right: q.right, top: q.top, bottom: q.bottom,
        cx: q.left + q.width / 2, cy: q.top + q.height / 2, rad: Math.max(q.width, q.height) / 2 + 6 });
    }
    return g;
  };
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
  // The layout has changed (or may have): where the strip goes and which positions fit are
  // worked out again, at once (so the controls are never drawn first in the wrong place) and
  // once more shortly after, when the page has finished with the event that caused it. A timer
  // and not a frame callback: those are held while the page holds the game (lib/pause.js).
  const touching = () => rightPtrs.size > 0 || leftPtr !== null;
  const refit = () => {
    placeSpecials();
    if (!touching()) { fitOffsets(); return true; }
    // A finger is down: nothing is moved under it, except that a turned screen shows its own
    // positions at once. The fitting waits for the finger (fitSoon tries again).
    if (shownOri !== oriKey()) showStored();
    return false;
  };
  let fitTimer = 0;
  const fitSoon = () => {
    if (fitTimer) return;
    fitTimer = setTimeout(() => { fitTimer = 0; if (!refit()) fitSoon(); }, 60);
  };
  const layoutChanged = () => {
    refit();
    geo = null;
    measureSoon();
    fitSoon();
  };
  const onViewportChange = layoutChanged;
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', onViewportChange);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onViewportChange);
  document.addEventListener('fullscreenchange', onViewportChange);
  document.addEventListener('webkitfullscreenchange', onViewportChange);
  document.addEventListener('visibilitychange', layoutChanged);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(layoutChanged);
    for (const el of [root, leftZone, rightZone, dpad, pad8, cluster]) ro.observe(el);
  }
  if (typeof MutationObserver === 'function') {
    const mo = new MutationObserver(layoutChanged);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    mo.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
  }

  // ---- Left thumb continuous 8-way tracking (D-Pad / 8-Btn / Stick)
  let leftPtr = null;
  let stickOrigin = null;
  let activeSector = -1;
  let liveDirs = [];

  const syncLiveDirSources = (timeStamp) => {
    for (const d of DIR_ACTIONS) {
      const on = !macroOverride && liveDirs.includes(d);
      setSource(`dir:${d}`, on ? `P1.${d}` : null, timeStamp);
    }
  };

  const setDirs = (dirs, timeStamp) => {
    liveDirs = dirs;
    if (dirs.includes('RIGHT') && !dirs.includes('LEFT')) lastHorizFacing = true;
    else if (dirs.includes('LEFT') && !dirs.includes('RIGHT')) lastHorizFacing = false;
    syncLiveDirSources(timeStamp);
    for (const d of DIR_ACTIONS) {
      dirEls[d].classList.toggle('active', dirs.includes(d));
    }
    const diag = dirs.length === 2 ? (
      (dirs.includes('UP') ? 'n' : 's') + (dirs.includes('LEFT') ? 'w' : 'e')
    ) : '';
    for (const cls in diagEls) diagEls[cls].classList.toggle('active', cls === diag);
    for (const [sec, el] of pad8BySector.entries()) {
      el.classList.toggle('active', sec >= 0 && sec === activeSector);
    }
    syncFacingIndicator();
  };

  const stopMacro = () => {
    macroRunId++;
    for (const id of macroTimers) clearTimeout(id);
    macroTimers = [];
    macroFrames = null;
    clearTimeout(macroWatch);
    macroWatch = 0;
    if (activeMacroBtn) { activeMacroBtn.classList.remove('active'); activeMacroBtn = null; }
    if (macroOverride) {
      macroOverride = false;
      setSource('macro', null, NaN);
      syncLiveDirSources(NaN);
    }
  };

  function runModernMotion(btn, variant, timeStamp) {
    const held = liveDirs.slice();
    const facingRight = resolveFacingRight();
    syncFacingIndicator();
    stopMacro();
    const { steps } = chooseModernMotion(held, facingRight, variant);
    if (!steps.length) return;
    const run = ++macroRunId;
    activeMacroBtn = btn;
    btn.classList.add('active');
    pulse(variant === 'ad' ? 14 : 9);
    macroOverride = true;
    syncLiveDirSources(timeStamp);
    // The game reads the keys once a frame, so a step has to be down across a frame for the game
    // to see it at all. With the game running (the page reports its frames, see gameFrame) the
    // steps are counted in frames: a moment in which the page does nothing then only delays the
    // motion. Timed by the clock, such a moment lets several steps fall due at once and the game
    // never sees them (the attack button included). The clock is still used where no frames are
    // reported: before the game runs, and while the page holds it.
    if (performance.now() - lastFrameAt < 250) {
      // the first step starts between two frames, so it gets one frame more
      macroFrames = { run, steps, i: 0, left: motionFrames(steps[0][1]) + 1 };
      setSource('macro', steps[0][0], timeStamp);
      // Frames stopped coming (the page holds the game): let go of the keys. Two looks in a row,
      // so that the look that falls due right after a stall does not end a motion the game has
      // not finished reading.
      let stale = 0;
      const watch = () => {
        if (run !== macroRunId) return;
        if (performance.now() - lastFrameAt > 300) {
          if (++stale >= 2) { stopMacro(); return; }
        } else stale = 0;
        macroWatch = setTimeout(watch, 150);
      };
      macroWatch = setTimeout(watch, 150);
      return;
    }
    let at = 0;
    for (const [actions, dur] of steps) {
      const fire = () => {
        if (run !== macroRunId) return;
        setSource('macro', actions, at === 0 ? timeStamp : NaN);
      };
      if (at === 0) fire();
      else macroTimers.push(setTimeout(fire, at));
      at += dur;
    }
    macroTimers.push(setTimeout(() => {
      if (run !== macroRunId) return;
      stopMacro();
    }, at));
  }

  /**
   * The page calls this once for every frame the game has shown (`n`: the game's frame count).
   * A motion in progress moves on by it: at most one step a call, so every step is down for at
   * least one reading of the keys, whatever the frame count did in between.
   */
  const gameFrame = (n) => {
    const passed = Number.isFinite(n) && lastFrame >= 0 && n > lastFrame ? n - lastFrame : 1;
    if (Number.isFinite(n)) lastFrame = n;
    lastFrameAt = performance.now();
    const m = macroFrames;
    if (!m || m.run !== macroRunId) return;
    m.left -= passed;
    if (m.left > 0) return;
    m.i++;
    if (m.i >= m.steps.length) { stopMacro(); return; }
    setSource('macro', m.steps[m.i][0], NaN);
    m.left = motionFrames(m.steps[m.i][1]);
  };

  const resetLeftVisuals = () => {
    dpadNub.style.transform = '';
    dpadRing.classList.remove('held');
    stickBase.classList.remove('active');
    stickKnob.style.transform = '';
    for (const el of pad8BySector.values()) el.classList.remove('active');
  };

  const hitTest8Pad = (clientX, clientY, isDown) => {
    const g = geometry();
    if (!g.pad8Cells.length) return -1;
    const r = g.pad8Rect;
    // On initial touch, ignore taps far outside the 8-button pad
    if (isDown && (clientX < r.left - 28 || clientX > r.right + 28 || clientY < r.top - 28 || clientY > r.bottom + 28)) {
      return null;
    }
    // Slight 5px hysteresis on the currently active key while sliding across cell seams
    if (!isDown && activeSector >= 0) {
      const cur = g.pad8Cells.find((c) => c.sector === activeSector);
      if (cur && clientX >= cur.left - 5 && clientX <= cur.right + 5 && clientY >= cur.top - 5 && clientY <= cur.bottom + 5) {
        return activeSector;
      }
    }
    for (const c of g.pad8Cells) {
      if (clientX >= c.left && clientX <= c.right && clientY >= c.top && clientY <= c.bottom) {
        return c.sector;
      }
    }
    // In a gap or dragged past the pad edge: snap to nearest outer directional key
    let best = -1, bestDist = Infinity;
    for (const c of g.pad8Cells) {
      if (!isDown && c.sector < 0) continue; // never drop to center neutral when sliding outside the grid
      const d = Math.hypot(clientX - c.cx, clientY - c.cy);
      if (d < bestDist) { bestDist = d; best = c.sector; }
    }
    return best;
  };

  const updateLeftPointer = (e, isDown = false) => {
    if (prefs.mode === '8btn') {
      const sec = hitTest8Pad(e.clientX, e.clientY, isDown);
      if (sec === null) return false;
      if (sec !== activeSector) {
        activeSector = sec;
        setDirs(sec >= 0 ? SECTOR_DIRS[sec] : [], e.timeStamp);
        if (sec >= 0) pulse(6);
      }
      return true;
    }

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

    const sector = sectorForDelta(dx, dy, activeSector, dead);
    if (sector !== activeSector) {
      activeSector = sector;
      setDirs(sector >= 0 ? SECTOR_DIRS[sector] : [], e.timeStamp);
      if (sector >= 0) pulse(6);
    }
    return true;
  };

  const clearLeft = () => {
    if (leftPtr !== null) ptrKinds.delete(leftPtr);
    leftPtr = null;
    stickOrigin = null;
    activeSector = -1;
    setDirs([], NaN);
    resetLeftVisuals();
    measureSoon();
  };

  leftZone.addEventListener('pointerdown', (e) => {
    if (editMode) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (prefs.mode === '8btn' && hitTest8Pad(e.clientX, e.clientY, true) === null) return;
    if (leftPtr !== null) {
      // One thumb holds the pad. A new touch while it is held means the touch held so far ended
      // without its pointerup reaching the page (see dropTouch below), so the new touch takes the
      // pad over. Before, the pad ignored it, and stayed held until something released everything.
      if (e.pointerType !== 'touch' || ptrKinds.get(leftPtr) !== 'touch') return;
      clearLeft();
    }
    e.preventDefault();
    leftPtr = e.pointerId;
    ptrKinds.set(e.pointerId, e.pointerType);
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
    updateLeftPointer(e, true);
    if (prefs.mode === 'dpad') dpadRing.classList.add('held');
  });
  leftZone.addEventListener('pointermove', (e) => {
    if (editMode || e.pointerId !== leftPtr) return;
    e.preventDefault();
    updateLeftPointer(e, false);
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
    if (hit) { rightPtrs.set(e.pointerId, hit); ptrKinds.set(e.pointerId, e.pointerType); }
    else { rightPtrs.delete(e.pointerId); ptrKinds.delete(e.pointerId); }
    const changed = setSource(`ptr:${e.pointerId}`, hit ? hit.actions : null, e.timeStamp);
    if (hit && (isDown || changed)) pulse(8);
    syncButtonVisuals();
  };

  const endRight = (e) => {
    if (!rightPtrs.has(e.pointerId) && !sourceCodes.has(`ptr:${e.pointerId}`)) return;
    rightPtrs.delete(e.pointerId);
    ptrKinds.delete(e.pointerId);
    measureSoon();
    setSource(`ptr:${e.pointerId}`, null, e.timeStamp);
    syncButtonVisuals();
  };

  rightZone.addEventListener('pointerdown', (e) => {
    if (editMode) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const hit = hitTestRight(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();
    try { rightZone.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    updateRightPointer(e, true, hit);
  });
  rightZone.addEventListener('pointermove', (e) => {
    if (editMode) return;
    if (!rightPtrs.has(e.pointerId) && !e.buttons) return;
    e.preventDefault();
    updateRightPointer(e, false);
  });
  rightZone.addEventListener('pointerup', (e) => { e.preventDefault(); endRight(e); });
  rightZone.addEventListener('pointercancel', (e) => { e.preventDefault(); endRight(e); });
  rightZone.addEventListener('lostpointercapture', endRight);

  for (const z of [leftZone, rightZone, shouldersBar, ...(specialsBar ? [specialsBar] : [])]) {
    z.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  // ---- Touches that ended without a word
  // A touch on the pad or a button is let go when its pointerup, pointercancel or
  // lostpointercapture comes. On an iPhone, none of them sometimes came: Re·ACT's pad, which works
  // as this one does, stayed down-right after the thumb had lifted, the character crouching until
  // the next fight (ActCadenza issue #1, IMG_2146 and IMG_2147; WebKit has lost pointerups under
  // load before). Not seen in the iOS 18.5 simulator. The touch events list every finger still on
  // the screen, so they are checked as well: with no finger left, no touch is held any more; and
  // where a touch's identifier is its pointer's id (WebKit, idsMatch: seen on the first touches),
  // a held touch that is not in the list has ended. Only pointers that fingers hold are let go:
  // not the Pause button's press, a motion of the SP / EX / AD strip, nor a mouse. A new touch of
  // the pad also takes it over (its pointerdown above).
  let downAt = null, idsMatch = null, idsSeen = 0;
  const dropTouch = (pid) => {
    if (pid === leftPtr) clearLeft();
    if (rightPtrs.has(pid)) {
      rightPtrs.delete(pid);
      setSource(`ptr:${pid}`, null, NaN);
      syncButtonVisuals();
      measureSoon();
    }
    if (shoulderPtrs.has(pid)) {
      shoulderPtrs.delete(pid);
      setSource(`sh:${pid}`, null, NaN);
      syncShoulderVisuals();
    }
    ptrKinds.delete(pid);
  };
  const checkTouches = (e) => {
    // the same touch, as a pointer (pointerdown comes first) and as a touch: the same id or not?
    if (e.type === 'touchstart' && downAt && idsMatch === null) {
      for (const c of e.changedTouches) {
        if (Math.abs(c.clientX - downAt.x) > 0.5 || Math.abs(c.clientY - downAt.y) > 0.5) continue;
        if (c.identifier !== downAt.id) idsMatch = false;
        else if (++idsSeen >= 3) idsMatch = true;
        break;
      }
      downAt = null;
    }
    const held = [];
    for (const [pid, kind] of ptrKinds) if (kind === 'touch') held.push(pid);
    if (!held.length) return;
    let gone = held;
    if (e.touches.length) {
      if (idsMatch !== true) return;
      const on = new Set(Array.from(e.touches, (t) => t.identifier));
      gone = held.filter((pid) => !on.has(pid));
    }
    for (const pid of gone) dropTouch(pid);
  };
  window.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch' && idsMatch === null) downAt = { id: e.pointerId, x: e.clientX, y: e.clientY };
  }, { capture: true, passive: true });
  for (const type of ['touchstart', 'touchend', 'touchcancel']) window.addEventListener(type, checkTouches, { capture: true, passive: true });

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
    root.dataset.mode = prefs.mode;
    root.dataset.layout = prefs.layout;
    root.dataset.macros = prefs.macros;
    root.dataset.specials = enableModernSpecials ? prefs.specials : 'off';
    root.dataset.shoulders = prefs.shoulders;
    root.style.setProperty('--tc-scale', String(prefs.scale));
    root.style.setProperty('--tc-opacity', String(prefs.opacity));
    showStored();
    const autoHidden = prefs.visibility === 'auto' && hasGamepad;
    const hidden = prefs.visibility === 'off' || autoHidden;
    root.classList.toggle('tc-hidden', hidden);
    document.body.classList.toggle('tc-overlay-hidden', hidden);
    if (hidden) {
      if (editMode) setEditMode(false);
      releaseAll();
    }
    layoutChanged();
    for (const fn of listeners) fn(prefs, { hasGamepad, hidden });
  };

  const releaseAll = () => {
    stopMacro();
    clearLeft();
    for (const pid of [...rightPtrs.keys()]) {
      rightPtrs.delete(pid);
      setSource(`ptr:${pid}`, null, NaN);
    }
    for (const pid of [...shoulderPtrs.keys()]) {
      shoulderPtrs.delete(pid);
      setSource(`sh:${pid}`, null, NaN);
    }
    ptrKinds.clear();
    for (const id of [...sourceCodes.keys()]) setSource(id, null, NaN);
    syncButtonVisuals();
    syncShoulderVisuals();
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

  const refreshLanguage = () => {
    lastShownFacing = null;
    syncFacingIndicator();
  };

  window.addEventListener('blur', releaseAll);
  window.addEventListener('pagehide', releaseAll);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') releaseAll(); });

  checkGamepads();
  applyVisualPrefs();

  return {
    getPrefs: () => ({
      ...prefs,
      ...Object.fromEntries(TOUCH_OFFSET_KEYS.map((k) => [k, sanitizeOffsets(prefs[k])])), // copies
    }),
    /** This page's own moved positions ({ land, port }), whichever field of the record holds them. */
    getOffsets: () => sanitizeOffsets(prefs[OFFS]),
    /** Where the groups are drawn in this orientation: the stored positions, fitted to the screen. */
    getShownOffsets: () => ({ l: [...shown.l], r: [...shown.r], s: [...shown.s] }),
    setPrefs(patch) {
      prefs = { ...prefs, ...patch };
      for (const k of TOUCH_OFFSET_KEYS) if (patch[k]) prefs[k] = sanitizeOffsets(patch[k]);
      persist();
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
    gameFrame,
    setEditMode,
    isEditing: () => editMode,
    resetOffsets,
    refreshLanguage,
    root,
  };
}
