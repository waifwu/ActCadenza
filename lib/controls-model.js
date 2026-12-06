// The host side of the controls for MELTY BLOOD Act Cadenza Ver.B.
// Shared by the controls page (lib/controls-page.js), the game page (lib/controls-host.js),
// the guide page (guide.js), and the touch controls (lib/touch-controls.js).
//
// Stored in localStorage under STORAGE_KEY as JSON:
//   { version: 1,
//     keys: { 'P1.A': ['KeyN'], 'PAUSE': ['Escape'], ... }   absent action: the default key;
//                                                            [] : no key at all
//     pads: { 1: { mode: 'auto'|'none'|'id', id }, 2: ... }  which controller is which player
//     deadzone: 0.4, stick: true,                            left stick as the d-pad
//     dirs: { 1: { up: ['b12'], ... } },                     extra direction sources (non-standard pads)
//     buttons: { 1: { A: 2, Q: -1 }, ... } }                 which controller button does what, per
//                                                            player: 0-based, -1 none; absent: the
//                                                            game's own button (PAD_FUNCTIONS)
//
// The runtime reads it as text (toRuntimeText, the MBR_CONTROLS format of hle_input.c).
// Act Cadenza has 6 keyboard buttons per player (0x4b298c): A, B, C, D, Q (Quick Action), and
// A+D (slot 5 throw shortcut, stored internally as D2 for config compatibility). In hle_input.c's
// key table those last two slots are named AD and AB, so runtimeAction() maps P1.Q / P2.Q ->
// P1.AD / P2.AD and P1.D2 / P2.D2 -> P1.AB / P2.AB.
//
// Controller button slots are the game's own (cfg.cfg; by default button n is function n, and
// button 10 pauses). The exe configures them in its Startup Menu (its "Controller 1..4" buttons),
// which the port answers without a user; the game's Options screen has no key configuration.
// So `buttons` is applied on the page: the game page hands the runtime a copy of the player's
// controller with its buttons rearranged (padRemapper below), and cfg.cfg stays as the game
// wrote it. The runtime's text format has no line for it.

export const STORAGE_KEY = 'mbac-controls-v1';
export const CHANNEL = 'mbac-controls';

/** KeyboardEvent.code -> DirectInput scancode, the table in runtime/host_web.c. */
export const DIK = Object.freeze({
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08,
  Digit8: 0x09, Digit9: 0x0A, Digit0: 0x0B, Minus: 0x0C, Equal: 0x0D, Backspace: 0x0E, Tab: 0x0F,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18,
  KeyP: 0x19, BracketLeft: 0x1A, BracketRight: 0x1B, Enter: 0x1C, ControlLeft: 0x1D,
  KeyA: 0x1E, KeyS: 0x1F, KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26,
  Semicolon: 0x27, Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2A, Backslash: 0x2B,
  KeyZ: 0x2C, KeyX: 0x2D, KeyC: 0x2E, KeyV: 0x2F, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34,
  Slash: 0x35, ShiftRight: 0x36, AltLeft: 0x38, Space: 0x39,
  F1: 0x3B, F2: 0x3C, F3: 0x3D, F4: 0x3E, F5: 0x3F, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44,
  Numpad7: 0x47, Numpad8: 0x48, Numpad9: 0x49, Numpad4: 0x4B, Numpad5: 0x4C, Numpad6: 0x4D,
  Numpad1: 0x4F, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, F11: 0x57, F12: 0x58,
  NumpadEnter: 0x9C, ControlRight: 0x9D, AltRight: 0xB8, Home: 0xC7, ArrowUp: 0xC8, PageUp: 0xC9,
  ArrowLeft: 0xCB, ArrowRight: 0xCD, End: 0xCF, ArrowDown: 0xD0, PageDown: 0xD1, Insert: 0xD2, Delete: 0xD3,
});

/**
 * Runtime scancode seen by hle_keymap_apply on the web build.
 * host_web.c maps Enter and NumpadEnter to DIK_F5 (0x3F) before hle_keymap_apply.
 */
export function runtimeDik(code) {
  if (code === 'Enter' || code === 'NumpadEnter') return 0x3F;
  return DIK[code];
}

/** Keys the browser keeps (runtime/host_web.c lets them through): never bindable. */
export const RESERVED = new Set(['F5', 'F11', 'F12', 'MetaLeft', 'MetaRight']);

/** Keys the game reads for itself outside the player keys. */
export const GAME_OTHER_KEYS = Object.freeze({
  F12: 'F12 (toggles texture filtering)',
  Escape: 'Esc (quits natively; pauses on the browser game page)',
});

export const ACTIONS = Object.freeze([
  { id: 'UP', label: 'Up' }, { id: 'DOWN', label: 'Down' }, { id: 'LEFT', label: 'Left' }, { id: 'RIGHT', label: 'Right' },
  { id: 'A', label: 'A' }, { id: 'B', label: 'B' }, { id: 'C', label: 'C' }, { id: 'D', label: 'D' },
  { id: 'Q', label: 'Q' }, { id: 'D2', label: 'A+D' },
]);

/** The game's own keys (table 0x4b298c), by KeyboardEvent.code. */
export const GAME_KEYS = Object.freeze({
  1: { UP: 'ArrowUp', DOWN: 'ArrowDown', LEFT: 'ArrowLeft', RIGHT: 'ArrowRight', A: 'KeyN', B: 'KeyM', C: 'Comma', D: 'Period', Q: 'KeyJ', D2: 'KeyK' },
  2: { UP: 'KeyT', DOWN: 'KeyG', LEFT: 'KeyF', RIGHT: 'KeyH', A: 'KeyZ', B: 'KeyX', C: 'KeyC', D: 'KeyV', Q: 'KeyA', D2: 'KeyS' },
  PAUSE: 'F5',
});

/** Map Act Cadenza's action name to hle_input.c's action_names[]. */
export function runtimeAction(action) {
  if (action === 'P1.Q') return 'P1.AD';
  if (action === 'P2.Q') return 'P2.AD';
  if (action === 'P1.D2') return 'P1.AB';
  if (action === 'P2.D2') return 'P2.AB';
  return action;
}

/**
 * Esc on the game page. Act Cadenza reads Esc in its main loop (0x44cc32) and calls ExitProcess(1)
 * immediately — mid-match included. The game's Pause key (F5) stays with the browser, so on the
 * game page Esc is Pause's default key and, when no other action claims it, still pauses instead
 * of quitting the session.
 */
export const PAGE_PAUSE = 'Escape';

/**
 * Browser-port default key overrides over GAME_KEYS:
 * - Player 1 moves with WASD instead of the arrow keys.
 * - Player 2's Q and A+D (originally A and S) move to 1 and 2 so they do not collide with WASD.
 * - Esc is Pause (PAGE_PAUSE) on the game page.
 */
export const PAGE_DEFAULT_KEYS = Object.freeze({
  'P1.UP': 'KeyW',
  'P1.DOWN': 'KeyS',
  'P1.LEFT': 'KeyA',
  'P1.RIGHT': 'KeyD',
  'P2.Q': 'Digit1',
  'P2.D2': 'Digit2',
  PAUSE: PAGE_PAUSE,
});

export function defaultKeyOf(action) {
  if (Object.prototype.hasOwnProperty.call(PAGE_DEFAULT_KEYS, action)) return PAGE_DEFAULT_KEYS[action];
  const [p, a] = action.split('.');
  return GAME_KEYS[p.slice(1)][a];
}

export function defaults() {
  return { version: 1, keys: {}, pads: { 1: { mode: 'auto' }, 2: { mode: 'auto' } }, deadzone: 0.4, stick: true, dirs: {}, buttons: {} };
}

export function load(storage = globalThis.localStorage) {
  let c = null;
  try { c = JSON.parse(storage.getItem(STORAGE_KEY) || 'null'); } catch { c = null; }
  const d = defaults();
  if (!c || c.version !== 1) return d;
  return {
    ...d, ...c,
    keys: { ...(c.keys || {}) },
    pads: { 1: { ...d.pads[1], ...(c.pads && c.pads[1]) }, 2: { ...d.pads[2], ...(c.pads && c.pads[2]) } },
    dirs: { ...(c.dirs || {}) },
    buttons: { ...(c.buttons || {}) },
  };
}

export function save(c, storage = globalThis.localStorage) {
  storage.setItem(STORAGE_KEY, JSON.stringify(c));
  parsed = null;
}

/**
 * The stored configuration, read and parsed once and kept until it changes: avoids repeated
 * localStorage reads and JSON.parse on every key press or touch.
 */
let parsed = null, watching = false, channel = null;
export function current() {
  if (!watching) {
    watching = true;
    const drop = () => { parsed = null; };
    try {
      globalThis.addEventListener('storage', (e) => { if (e.key === STORAGE_KEY || e.key === null) drop(); });
    } catch { /* not a page */ }
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.addEventListener('message', (e) => { if (e.data && e.data.type === 'config') drop(); });
    } catch { /* no BroadcastChannel: the storage event still does it */ }
  }
  return parsed || (parsed = load());
}

/** The keys bound to an action ('P1.A', 'P1.Q', 'PAUSE'): the user's list, or the default key. */
export function keysOf(c, action) {
  if (Object.prototype.hasOwnProperty.call(c.keys, action)) return c.keys[action];
  return [defaultKeyOf(action)];
}

export function allActions() {
  const out = [];
  for (const p of [1, 2]) for (const a of ACTIONS) out.push({ action: `P${p}.${a.id}`, player: p, label: a.label });
  out.push({ action: 'PAUSE', player: 0, label: 'Pause' });
  return out;
}

/**
 * Problems with a configuration: [{ level: 'error'|'warn', text, actions: [...] }].
 */
export function conflicts(c) {
  const out = [];
  const byKey = new Map();
  const byEnter = [];
  for (const { action } of allActions()) {
    const ks = keysOf(c, action);
    if (!ks.length) out.push({ level: 'warn', code: 'no-key', text: `${action} has no key`, actions: [action] });
    for (const k of ks) {
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(action);
      if (k === 'Enter' || k === 'NumpadEnter') byEnter.push({ k, action });
    }
  }
  for (const [k, acts] of byKey) {
    if (acts.length > 1) out.push({ level: 'error', code: 'dup', key: k, text: `${keyLabel(k)} is bound to ${acts.join(' and ')}: only one of them will work`, actions: acts });
    if (RESERVED.has(k)) out.push({ level: 'error', code: 'reserved', key: k, text: `${keyLabel(k)} is kept by the browser and never reaches the game`, actions: acts });
  }
  if (byEnter.some((x) => x.k === 'Enter') && byEnter.some((x) => x.k === 'NumpadEnter')) {
    const acts = [...new Set(byEnter.map((x) => x.action))];
    if (acts.length > 1) {
      out.push({ level: 'error', code: 'enter', text: `Enter and Num Enter share one code in the browser build (${acts.join(' and ')})`, actions: acts });
    }
  }
  if (c.pads[1].mode === 'id' && c.pads[2].mode === 'id' && c.pads[1].id && c.pads[1].id === c.pads[2].id) {
    out.push({ level: 'warn', code: 'same-pad', text: 'Both players are set to the same controller: the second one of that kind goes to player 2', actions: [] });
  }
  return out;
}

export function keyLabel(code) {
  if (!code) return '—';
  const m = /^Key([A-Z])$/.exec(code) || /^Digit(\d)$/.exec(code);
  if (m) return m[1];
  const names = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Comma: ',', Period: '.', Slash: '/', Semicolon: ';',
    Quote: "'", BracketLeft: '[', BracketRight: ']', Backslash: '\\', Minus: '-', Equal: '=', Backquote: '`', Space: 'Space',
    ShiftLeft: 'Left Shift', ShiftRight: 'Right Shift', ControlLeft: 'Left Ctrl', ControlRight: 'Right Ctrl', AltLeft: 'Left Alt', AltRight: 'Right Alt', Escape: 'Esc' };
  if (names[code]) return names[code];
  return code.replace(/^Numpad/, 'Num ');
}

// ------------------------------------------------------------ controller buttons
/**
 * The game's controller functions, and the joystick button ("slot") each one reads with the
 * game's own configuration as it first writes it (cfg.cfg: function n reads button n). The names
 * are the exe's, from the controller dialog of its Startup Menu. Checked in the native build, a
 * scripted controller's button against the keys: slots 0..5 are a player's six keys in order,
 * slot 5 does what A and D pressed together do, slot 6 what A and B do, slots 4 and 7 what A, B
 * and C do (from where they were pressed: standing, with a full gauge), and slot 9 opens the
 * Pause Menu. Slot 8 did nothing there and is not offered.
 */
export const PAD_FUNCTIONS = Object.freeze([
  { id: 'A', label: 'A', slot: 0 }, { id: 'B', label: 'B', slot: 1 }, { id: 'C', label: 'C', slot: 2 },
  { id: 'D', label: 'D', slot: 3 }, { id: 'Q', label: 'Q', slot: 4 }, { id: 'AD', label: 'A+D', slot: 5 },
  { id: 'AB', label: 'A+B', slot: 6 }, { id: 'ABC', label: 'A+B+C', slot: 7 }, { id: 'PAUSE', label: 'Pause', slot: 9 },
]);
export const PAD_SLOTS = 10;   // the joystick buttons the game uses: 0..9
export const PAD_BUTTONS = 32; // the buttons the runtime reads of a controller (runtime/host_pad.h)
export const PAD_MAX = 4;      // the controllers the runtime looks at (HOST_PAD_MAX)
const DIRS = ['up', 'down', 'left', 'right'];
const NAMED_SLOTS = new Set(PAD_FUNCTIONS.map((f) => f.slot));

/** The controller button (0-based) that player p's function reads; -1: none. */
export function buttonOf(c, p, id) {
  const f = PAD_FUNCTIONS.find((x) => x.id === id);
  const m = c.buttons && c.buttons[p];
  const v = m && Object.hasOwn(m, id) ? m[id] : f.slot;
  return Number.isInteger(v) && v >= -1 && v < PAD_BUTTONS ? v : f.slot;
}

/** Whether player p's buttons differ from the game's own layout. */
export function hasButtonMap(c, p) {
  return PAD_FUNCTIONS.some((f) => buttonOf(c, p, f.id) !== f.slot);
}

/**
 * Gives player p's function `id` the controller button b (-1: none). A function that had b takes
 * the button `id` gives up, so no button ever does two things. Returns { other, handed }: the
 * function that changed with it (or null) and the button it took.
 */
export function setButton(c, p, id, b) {
  const handed = buttonOf(c, p, id);
  const m = {};
  for (const f of PAD_FUNCTIONS) m[f.id] = buttonOf(c, p, f.id);
  let other = null;
  if (b >= 0) for (const f of PAD_FUNCTIONS) if (f.id !== id && m[f.id] === b) { m[f.id] = handed; other = f.id; }
  m[id] = b;
  for (const f of PAD_FUNCTIONS) if (m[f.id] === f.slot) delete m[f.id];
  c.buttons = { ...(c.buttons || {}) };
  if (Object.keys(m).length) c.buttons[p] = m;
  else delete c.buttons[p];
  return { other, handed };
}

/** The button of a direction source ('b12' -> 12); -1 for an axis source. */
function dirButton(s) {
  return typeof s === 'string' && (s[0] === 'b' || s[0] === 'B') ? parseInt(s.slice(1), 10) : -1;
}

/**
 * How player p's controller is shown to the runtime when its buttons are rearranged; null when
 * they are not, and the controller then goes through untouched.
 *   src[i]  the controller button that button i of the copy shows (-1: never pressed). Buttons
 *           0..9 are the game's slots; from 10 up every button stays where it is, so a standard
 *           controller's d-pad (12..15) and the direction sources there read as before.
 *   spare   controller button -> button of the copy, for this player's button direction sources
 *           below 10: their own place now shows a function's button, so the copy repeats them at
 *           the top (31, 30, ...) and the game page's text names those (toRuntimeText). A
 *           controller with that many buttons of its own loses those top ones while rearranged.
 *   length  how many buttons the copy must at least report.
 */
export function buttonPlan(c, p) {
  if (!hasButtonMap(c, p)) return null;
  const src = Array.from({ length: PAD_BUTTONS }, (_, i) => i);
  const used = new Set();
  for (const f of PAD_FUNCTIONS) {
    const b = buttonOf(c, p, f.id);
    src[f.slot] = b;
    if (b >= 0) used.add(b);
  }
  // a slot without a named function keeps its own button, unless a function now has that button
  for (let i = 0; i < PAD_SLOTS; i++) if (!NAMED_SLOTS.has(i) && used.has(i)) src[i] = -1;
  const spare = new Map();
  const dirs = (c.dirs && c.dirs[p]) || {};
  for (const d of DIRS) for (const s of (dirs[d] || []).slice(0, 2)) {
    const b = dirButton(s);
    if (!(b >= 0 && b < PAD_SLOTS) || spare.has(b)) continue;
    const at = PAD_BUTTONS - 1 - spare.size;
    spare.set(b, at);
    src[at] = b;
  }
  return { src, spare, length: spare.size ? PAD_BUTTONS : PAD_SLOTS };
}

/** A button's value as the runtime reads it (host_pad.c js_pads_read). */
const buttonValue = (v) => (!v ? 0 : typeof v === 'number' ? v : (v.pressed && !(v.value > 0) ? 1 : +v.value || 0));

/** The copy of controller g that the runtime reads under a plan: the same controller, other buttons. */
export function remapPad(g, plan) {
  const from = g.buttons || [];
  const n = Math.min(PAD_BUTTONS, Math.max(from.length, plan.length));
  const buttons = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = plan.src[i];
    buttons[i] = s >= 0 && s < from.length ? buttonValue(from[s]) : 0;
  }
  return { id: g.id, index: g.index, connected: g.connected, mapping: g.mapping, buttons, axes: g.axes };
}

/**
 * Player p's `pad` line as the runtime understands it (toRuntimeText writes it, config_parse
 * reads it): { mode: 'auto' | 'none' | 'id', needle }. An id is cut at a '#' or a line end and
 * to 95 characters; with nothing left the line is not understood and the player stays on auto.
 */
export function padRule(c, p) {
  const pc = (c.pads && c.pads[p]) || { mode: 'auto' };
  if (pc.mode === 'none') return { mode: 'none' };
  if (pc.mode === 'id' && pc.id) {
    const needle = String(pc.id).split(/[#\r\n]/)[0].trimStart().slice(0, 95).toLowerCase();
    if (needle) return { mode: 'id', needle };
  }
  return { mode: 'auto' };
}

/**
 * Which controller is which player, worked out as the runtime does (hle_input.c assign_pads):
 * a player keeps its controller while it stays connected; a free player takes the first free
 * controller, those set to one by id first. The function returned is given each list the runtime
 * reads, in order, and the players' rules, and returns the list position of each player's
 * controller (-1: none). The runtime tells controllers apart by index and id; so does this.
 * (An id with characters outside ASCII is cut by bytes there and by characters here.)
 */
export function padAssigner() {
  const held = [null, null];
  const at = [-1, -1];
  const taken = [false, false, false, false];
  const there = (g) => !!g && g.connected !== false;
  return (list, rules) => {
    const n = Math.min(PAD_MAX, list ? list.length : 0);
    taken.fill(false);
    for (let s = 0; s < 2; s++) {
      at[s] = -1;
      if (!held[s] || rules[s].mode === 'none') { held[s] = null; continue; }
      for (let i = 0; i < n; i++) {
        const g = list[i];
        if (!there(g) || taken[i] || (g.index | 0) !== held[s].index || String(g.id || '') !== held[s].id) continue;
        at[s] = i;
        taken[i] = true;
        break;
      }
      if (at[s] < 0) held[s] = null;
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let s = 0; s < 2; s++) {
        const r = rules[s];
        if (held[s] || r.mode === 'none' || (pass === 0) !== (r.mode === 'id')) continue;
        for (let i = 0; i < n; i++) {
          const g = list[i];
          if (!there(g) || taken[i]) continue;
          const id = String(g.id || '');
          if (r.mode === 'id' && !id.slice(0, 90).toLowerCase().includes(r.needle)) continue;
          held[s] = { index: g.index | 0, id };
          at[s] = i;
          taken[i] = true;
          break;
        }
      }
    }
    return at;
  };
}

/**
 * The game page's reader of controllers: read(list) is given what the Gamepad API (or a test)
 * returns, once for every list the runtime reads, and returns what the runtime gets. Without
 * rearranged buttons that is the same list; with them, a copy of the list in which the player's
 * controller is its remapPad copy. configure(c) takes the configuration at the moment its text
 * is handed to the runtime, so both change on the same frame.
 */
export function padRemapper() {
  const assign = padAssigner();
  let rules = [{ mode: 'auto' }, { mode: 'auto' }];
  let plans = [null, null];
  return {
    configure(c) {
      rules = [padRule(c, 1), padRule(c, 2)];
      plans = [buttonPlan(c, 1), buttonPlan(c, 2)];
    },
    read(list) {
      const at = assign(list, rules); // every time, mapped or not: who has which controller carries over
      if (!plans[0] && !plans[1]) return list;
      let out = null;
      for (let s = 0; s < 2; s++) {
        if (!plans[s] || at[s] < 0) continue;
        if (!out) out = Array.from(list);
        out[at[s]] = remapPad(list[at[s]], plans[s]);
      }
      return out || list;
    },
  };
}

/**
 * The runtime's text format (hle_input.c config_parse). With `page`, the text is the one for the
 * game page, where a player's rearranged buttons (buttonPlan) move that player's button
 * direction sources to their spare buttons; without it the sources keep their real numbers.
 */
export function toRuntimeText(c, { page = false } = {}) {
  const lines = ['# MELTY BLOOD Act Cadenza Ver.B port: controls (lib/controls-model.js)'];
  for (const { action } of allActions()) {
    const hasOwn = Object.prototype.hasOwnProperty.call(c.keys, action);
    if (action === 'PAUSE') {
      if (!hasOwn) continue;
    } else if (!hasOwn && !Object.prototype.hasOwnProperty.call(PAGE_DEFAULT_KEYS, action)) {
      continue;
    }
    const raw = hasOwn ? c.keys[action] : [PAGE_DEFAULT_KEYS[action]];
    const ks = raw.filter((k) => runtimeDik(k) !== undefined && !RESERVED.has(k));
    const rt = runtimeAction(action);
    if (!ks.length) lines.push(`key ${rt} none`);
    for (const k of ks) lines.push(`key ${rt} 0x${runtimeDik(k).toString(16).padStart(2, '0')}   # ${action} -> ${k}`);
  }
  for (const p of [1, 2]) {
    const pc = c.pads[p] || { mode: 'auto' };
    lines.push(pc.mode === 'id' && pc.id ? `pad ${p} id ${pc.id}` : `pad ${p} ${pc.mode === 'none' ? 'none' : 'auto'}`);
    const plan = buttonPlan(c, p);
    const dirs = c.dirs[p] || {};
    for (const d of DIRS) for (const s of (dirs[d] || []).slice(0, 2)) {
      const b = dirButton(s);
      lines.push(`dir ${p} ${d} ${page && plan && plan.spare.has(b) ? `b${plan.spare.get(b)}` : s}`);
    }
    if (plan) {
      const list = PAD_FUNCTIONS.filter((f) => buttonOf(c, p, f.id) !== f.slot)
        .map((f) => { const b = buttonOf(c, p, f.id); return `${f.label}=${b < 0 ? 'none' : `button ${b + 1}`}`; });
      lines.push(`# player ${p}'s controller buttons: ${list.join(', ')} (applied by the game page; the native build has no line for it)`);
    }
  }
  lines.push(`deadzone ${Number(c.deadzone ?? 0.4).toFixed(2)}`);
  lines.push(`stick ${c.stick === false ? 'off' : 'on'}`);
  return lines.join('\n') + '\n';
}

/** The text for the runtime on the game page: toRuntimeText, plus Esc on Pause unless another action has Esc. */
export function pageRuntimeText(c) {
  const text = toRuntimeText(c, { page: true });
  const taken = Object.values(c.keys).some((ks) => Array.isArray(ks) && ks.includes(PAGE_PAUSE));
  if (taken) return text;
  return `${text}key PAUSE 0x${DIK[PAGE_PAUSE].toString(16).padStart(2, '0')}   # ${PAGE_PAUSE}: pauses on the game page (the game's own Esc quits it)\n`;
}
