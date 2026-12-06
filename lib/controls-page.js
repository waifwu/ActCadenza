// The controls page (controls.html) for MELTY BLOOD Act Cadenza Ver.B:
// keyboard bindings for both players and host-side controller assignment, stick/deadzone,
// non-standard D-pad mapping, and which controller button does what (lib/controls-model.js,
// localStorage). The game's own button layout is set in the exe's Startup Menu, which the port
// does not show, so the buttons chosen here are rearranged by the game page before the game
// reads them (padRemapper); the game's cfg.cfg is not changed.

import * as M from './controls-model.js';
import { isPhoneLike } from './touch-controls.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const embedded = params.get('embedded') === '1';
const phone = isPhoneLike();
if (phone) document.documentElement.classList.add('phone');
const cancelHow = phone ? 'tap it again to cancel' : 'Esc cancels';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let cfg = M.load();
let capture = null; // { kind: 'key', action } | { kind: 'dir', player, d } | { kind: 'btn', player, fn }
const bc = (() => { try { return new BroadcastChannel(M.CHANNEL); } catch { return null; } })();

function say(text, kind = '') { const m = $('msg'); m.textContent = text; m.className = `note ${kind}`; }

// ------------------------------------------------------------ keyboard
function saveCfg() {
  M.save(cfg);
  if (bc) bc.postMessage({ type: 'config' });
  render();
}

function bindKey(action, code) {
  const old = M.keysOf(cfg, action);
  const handed = old[0] && old[0] !== M.PAGE_PAUSE ? old[0] : null;
  let swapped = null;
  for (const { action: other } of M.allActions()) {
    if (other === action) continue;
    const ks = M.keysOf(cfg, other);
    if (!ks.includes(code)) continue;
    const rest = ks.filter((k) => k !== code);
    if (handed && !rest.includes(handed)) rest.unshift(handed);
    cfg.keys[other] = rest;
    swapped = other;
  }
  cfg.keys[action] = [code];
  saveCfg();
  say(swapped
    ? `${action} is now ${M.keyLabel(code)}; ${swapped} took ${handed ? M.keyLabel(handed) : 'no key'}.`
    : `${action} is now ${M.keyLabel(code)}.`);
}

const DIR_DEG = { UP: -90, DOWN: 90, LEFT: 180, RIGHT: 0, ArrowUp: -90, ArrowDown: 90, ArrowLeft: 180, ArrowRight: 0 };
const arrSvg = (deg, title = '') => `<svg class="mb-arr"${deg ? ` style="--r:${deg}deg"` : ''}${title ? ` aria-label="${esc(title)}"` : ' aria-hidden="true"'}><use href="#mb-arr"/></svg>`;
const btnHtml = (ch) => `<span class="mb-btn ${ch.toLowerCase()}">${ch}</span>`;

function actionHtml(id, label) {
  if (Object.hasOwn(DIR_DEG, id)) return `<span class="act-in">${arrSvg(DIR_DEG[id])}<span>${esc(label)}</span></span>`;
  if (/^[ABCDQ]$/.test(label)) return `<span class="act-in">${btnHtml(label)}</span>`;
  if (id === 'D2') return `<span class="act-in"><span class="mb-combo">${btnHtml('A')}<span class="mb-plus">+</span>${btnHtml('D')}</span><span class="muted">throw</span></span>`;
  return esc(label);
}

/** A controller function as the keyboard table shows its buttons: A, A+B+C, or a word. */
function fnHtml(f) {
  const parts = f.label.split('+');
  if (!parts.every((x) => /^[ABCDQ]$/.test(x))) return esc(f.label);
  if (parts.length === 1) return `<span class="act-in">${btnHtml(f.label)}</span>`;
  return `<span class="act-in"><span class="mb-combo">${parts.map(btnHtml).join('<span class="mb-plus">+</span>')}</span></span>`;
}

// Where a button sits on a controller with the standard layout (the Gamepad API's numbering).
const STD_BUTTON = ['↓ face', '→ face', '← face', '↑ face', 'L1', 'R1', 'L2', 'R2', 'Select', 'Start', 'L3', 'R3', 'd-pad ↑', 'd-pad ↓', 'd-pad ←', 'd-pad →', 'Home'];
function buttonLabel(b, g) {
  if (b < 0) return 'no button';
  return g && g.mapping === 'standard' && STD_BUTTON[b] ? `Button ${b + 1} (${STD_BUTTON[b]})` : `Button ${b + 1}`;
}

function keyListHtml(ks) {
  if (!ks.length) return 'no key';
  return ks.map((k) => (Object.hasOwn(DIR_DEG, k) ? arrSvg(DIR_DEG[k], M.keyLabel(k)) : esc(M.keyLabel(k)))).join(', ');
}

function keyRow(action, label) {
  const ks = M.keysOf(cfg, action);
  const isDefault = !Object.prototype.hasOwnProperty.call(cfg.keys, action);
  const cap = capture && capture.kind === 'key' && capture.action === action;
  const bad = conflictSet.has(action);
  const id = action.includes('.') ? action.split('.')[1] : action;
  return `<tr><td class="act">${actionHtml(id, label)}</td><td><button type="button" class="bind${cap ? ' capturing' : ''}${bad ? ' conflict' : ''}${isDefault ? '' : ' changed'}" data-key="${action}">${cap ? 'Press a key…' : keyListHtml(ks)}</button></td>
    <td><button type="button" class="secondary small" data-clear="${action}" title="Leave without a key">Clear</button></td></tr>`;
}

let conflictSet = new Set();
function renderKeys() {
  const problems = M.conflicts(cfg);
  conflictSet = new Set(problems.filter((p) => p.level === 'error').flatMap((p) => p.actions));
  $('key-players').innerHTML = [1, 2].map((p) => `<div><h3>Player ${p}</h3><table><tbody>${M.ACTIONS.map((a) => keyRow(`P${p}.${a.id}`, a.label)).join('')}</tbody></table>
    <div class="row"><button type="button" class="secondary small" data-reset-keys="${p}">Player ${p} defaults</button></div></div>`).join('');
  $('key-global').innerHTML = keyRow('PAUSE', 'Pause (both)');
  $('problems').innerHTML = problems.map((p) => `<li class="${p.level}">${esc(p.text)}</li>`).join('');
}

// ------------------------------------------------------------ controllers
const prev = new Map();
const learnedHats = new Map();
function pads() {
  try { return Array.from(navigator.getGamepads ? navigator.getGamepads() : []).filter((g) => g && g.connected !== false); } catch { return []; }
}
const pressed = (b) => (typeof b === 'number' ? b > 0.5 : b && (b.pressed || b.value > 0.5));

function assignment(list) {
  const out = { 1: null, 2: null };
  const taken = new Set();
  for (const pass of ['id', 'auto']) {
    for (const p of [1, 2]) {
      const pc = cfg.pads[p];
      if (out[p] || pc.mode !== pass) continue;
      const g = list.find((x) => !taken.has(x.index) && (pass === 'auto' || (pc.id && x.id.includes(pc.id))));
      if (g) { out[p] = g; taken.add(g.index); }
    }
  }
  return out;
}

function dirsOf(g, p) {
  const d = { up: false, down: false, left: false, right: false };
  const std = g.mapping === 'standard';
  if (std) ['up', 'down', 'left', 'right'].forEach((k, i) => { if (pressed(g.buttons[12 + i])) d[k] = true; });
  else {
    const hats = learnedHats.get(g.index) || new Set();
    g.axes.forEach((v, i) => { if (v > 1.05) hats.add(i); });
    learnedHats.set(g.index, hats);
    for (const i of hats) {
      const v = g.axes[i];
      if (v < -1.05 || v > 1.05) continue;
      const k = Math.round((v + 1) * 3.5);
      const dirs = [['up'], ['up', 'right'], ['right'], ['down', 'right'], ['down'], ['down', 'left'], ['left'], ['up', 'left']][k] || [];
      for (const x of dirs) d[x] = true;
    }
  }
  if (cfg.stick !== false && g.axes.length >= 2) {
    const x = g.axes[0], y = g.axes[1];
    if (Math.hypot(x, y) >= cfg.deadzone) {
      const s = ((Math.floor((Math.atan2(-y, x) * 180 / Math.PI + 22.5) / 45) % 8) + 8) % 8;
      const dirs = [['right'], ['up', 'right'], ['up'], ['up', 'left'], ['left'], ['down', 'left'], ['down'], ['down', 'right']][s];
      for (const k of dirs) d[k] = true;
    }
  }
  for (const [k, srcs] of Object.entries((cfg.dirs[p] || {}))) for (const s of srcs) {
    const i = parseInt(s.slice(1), 10);
    if (s[0] === 'b' && pressed(g.buttons[i])) d[k] = true;
    if (s[0] === 'a' && g.axes[i] !== undefined && (s.endsWith('-') ? g.axes[i] < -0.5 : g.axes[i] > 0.5)) d[k] = true;
  }
  if (d.up && d.down) d.up = false;
  if (d.left && d.right) d.right = false;
  return d;
}

function liveText(g, p) {
  if (!g) return 'no controller';
  const d = dirsOf(g, p);
  const num = d.down ? (d.left ? 1 : d.right ? 3 : 2) : d.up ? (d.left ? 7 : d.right ? 9 : 8) : d.left ? 4 : d.right ? 6 : 5;
  const held = [];
  for (let i = 0; i < Math.min(g.buttons.length, 16); i++) {
    if (g.mapping === 'standard' && i >= 12 && i <= 15) continue;
    if (pressed(g.buttons[i])) held.push(`B${i + 1}`);
  }
  return `direction ${num}${held.length ? `, ${held.join(' ')}` : ''}`;
}

function renderPads() {
  const list = pads();
  lastCount = list.length;
  const who = assignment(list);
  $('pad-list').innerHTML = list.length ? list.map((g) => {
    const p = who[1] === g ? 'player 1' : who[2] === g ? 'player 2' : 'not used';
    return `<li><b>${esc(g.id)}</b> <span class="muted">(${g.mapping === 'standard' ? 'standard layout' : 'non-standard layout'}, ${g.buttons.length} buttons, ${g.axes.length} axes): ${p}</span></li>`;
  }).join('') : '<li class="muted">None.</li>';
  const ids = [...new Set(list.map((g) => g.id))];
  $('pad-players').innerHTML = [1, 2].map((p) => {
    const pc = cfg.pads[p];
    const opts = [['auto', 'The next free controller'], ['none', 'None (keyboard only)'], ...ids.map((id) => [`id:${id}`, id])];
    if (pc.mode === 'id' && pc.id && !ids.includes(pc.id)) opts.push([`id:${pc.id}`, `${pc.id} (not connected)`]);
    const cur = pc.mode === 'id' ? `id:${pc.id}` : pc.mode;
    const g = who[p];
    const dirs = cfg.dirs[p] || {};
    const dirRows = ['up', 'down', 'left', 'right'].map((d) => {
      const cap = capture && capture.kind === 'dir' && capture.player === p && capture.d === d;
      const srcs = (dirs[d] || []).map((s) => (s[0] === 'b' ? `button ${parseInt(s.slice(1), 10) + 1}` : `axis ${parseInt(s.slice(1), 10) + 1} ${s.endsWith('-') ? '−' : '+'}`));
      return `<button type="button" class="bind small${cap ? ' capturing' : ''}" data-dir="${p}:${d}">${cap ? 'Press…' : `${d}: ${esc(srcs.join(', ') || 'automatic')}`}</button>`;
    }).join(' ');
    const btnRows = M.PAD_FUNCTIONS.map((f) => {
      const b = M.buttonOf(cfg, p, f.id);
      const cap = capture && capture.kind === 'btn' && capture.player === p && capture.fn === f.id;
      return `<tr><td class="act">${fnHtml(f)}</td><td><button type="button" class="bind${cap ? ' capturing' : ''}${b === f.slot ? '' : ' changed'}" data-btn="${p}:${f.id}">${cap ? 'Press a button…' : esc(buttonLabel(b, g))}</button></td>
        <td><button type="button" class="secondary small" data-clear-btn="${p}:${f.id}" title="Leave without a button">Clear</button></td></tr>`;
    }).join('');
    return `<div><h3>Player ${p}</h3>
      <div class="row"><label>Controller <select data-assign="${p}">${opts.map(([v, t]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label></div>
      <p class="live" id="live-${p}">${esc(liveText(g, p))}</p>
      <h4>Buttons</h4>
      <table><tbody>${btnRows}</tbody></table>
      <div class="row"><button type="button" class="secondary small" data-reset-btns="${p}">Player ${p} default buttons</button></div>
      <details><summary>D-pad of a non-standard controller</summary><p class="note">Only needed when the d-pad does not move the character: click a direction, then press it on the controller.</p>
      <div class="row">${dirRows}</div><button type="button" class="secondary small" data-clear-dirs="${p}">Automatic</button></details></div>`;
  }).join('');
}

function render() {
  renderKeys();
  if (!$('pads').hidden) renderPads();
  $('stick').checked = cfg.stick !== false;
  $('deadzone').value = cfg.deadzone;
  $('deadzone-v').textContent = Number(cfg.deadzone).toFixed(2);
  $('text').textContent = M.toRuntimeText(cfg);
}

let lastCount = -1;
let pollRaf = 0;

function shouldPoll() {
  return document.visibilityState !== 'hidden' && (!$('pads').hidden || (capture && capture.kind !== 'key'));
}

function syncPoll() {
  if (shouldPoll()) {
    if (!pollRaf) pollRaf = requestAnimationFrame(poll);
  } else if (pollRaf) {
    cancelAnimationFrame(pollRaf);
    pollRaf = 0;
    prev.clear();
  }
}

function poll() {
  pollRaf = 0;
  if (!shouldPoll()) { prev.clear(); return; }
  const list = pads();
  if (capture && capture.kind === 'dir') {
    for (const g of list) {
      const was = prev.get(g.index);
      if (!was) continue;
      for (let b = 0; b < g.buttons.length; b++) {
        if (!pressed(g.buttons[b]) || pressed(was.buttons[b])) continue;
        onPadDir({ button: b });
        break;
      }
      if (capture && capture.kind === 'dir') {
        for (let a = 0; a < g.axes.length; a++) {
          const v = g.axes[a], w = was.axes[a];
          if (Math.abs(v) > 1.05 || Math.abs(w) > 1.05) continue;
          if (Math.abs(w) < 0.3 && Math.abs(v) > 0.6) { onPadDir({ axis: a, sign: v < 0 ? '-' : '+' }); break; }
        }
      }
    }
  }
  if (capture && capture.kind === 'btn') {
    // the player's own controller when it has one; a d-pad of the standard layout is never a button
    const mine = assignment(list)[capture.player];
    for (const g of (mine ? [mine] : list)) {
      const was = prev.get(g.index);
      if (!was) continue;
      const n = Math.min(g.buttons.length, M.PAD_BUTTONS);
      let hit = -1;
      for (let b = 0; b < n && hit < 0; b++) {
        if (g.mapping === 'standard' && b >= 12 && b <= 15) continue;
        if (pressed(g.buttons[b]) && !pressed(was.buttons[b])) hit = b;
      }
      if (hit >= 0) { onPadButton(hit); break; }
    }
  }
  for (const g of list) prev.set(g.index, { buttons: g.buttons.map((b) => (pressed(b) ? 1 : 0)), axes: Array.from(g.axes) });
  if (!$('pads').hidden) {
    const who = assignment(list);
    for (const p of [1, 2]) { const el = $(`live-${p}`); if (el) el.textContent = liveText(who[p], p); }
    if (list.length !== lastCount) { lastCount = list.length; renderPads(); }
  }
  if (shouldPoll()) pollRaf = requestAnimationFrame(poll);
}

function onPadDir(what) {
  const c = capture;
  capture = null;
  const s = what.button !== undefined ? `b${what.button}` : `a${what.axis}${what.sign}`;
  const dirs = cfg.dirs[c.player] = { ...(cfg.dirs[c.player] || {}) };
  dirs[c.d] = [s];
  saveCfg();
  say(`Player ${c.player}: ${c.d} also comes from ${what.button !== undefined ? `button ${what.button + 1}` : `axis ${what.axis + 1} ${what.sign}`}.`);
}

const fnOf = (id) => M.PAD_FUNCTIONS.find((f) => f.id === id);
const buttonText = (b) => (b < 0 ? 'no button' : `button ${b + 1}`);

function onPadButton(b) {
  const c = capture;
  capture = null;
  const { other, handed } = M.setButton(cfg, c.player, c.fn, b);
  saveCfg();
  say(other
    ? `Player ${c.player}: ${fnOf(c.fn).label} is now ${buttonText(b)}; ${fnOf(other).label} took ${buttonText(handed)}.`
    : `Player ${c.player}: ${fnOf(c.fn).label} is now ${buttonText(b)}.`);
}

// ------------------------------------------------------------ events
document.addEventListener('click', (e) => {
  const t = e.target.closest('button, input');
  if (!t) return;
  const d = t.dataset;
  if (t.classList.contains('capturing')) { capture = null; say('Cancelled.'); render(); syncPoll(); return; }
  if (d.key) { capture = { kind: 'key', action: d.key }; say(phone ? `Press the new key for ${d.key} (${cancelHow}).` : `Press the new key for ${d.key}, or Esc to cancel.`); render(); }
  else if (d.clear) { cfg.keys[d.clear] = []; saveCfg(); say(`${d.clear} has no key now.`); }
  else if (d.resetKeys) { for (const k of Object.keys(cfg.keys)) if (k.startsWith(`P${d.resetKeys}.`)) delete cfg.keys[k]; saveCfg(); say(`Player ${d.resetKeys} has the default keys again.`); }
  else if (d.dir) { const [p, dd] = d.dir.split(':'); capture = { kind: 'dir', player: Number(p), d: dd }; say(`Press ${dd} on the controller (${cancelHow}).`); render(); syncPoll(); }
  else if (d.clearDirs) { delete cfg.dirs[d.clearDirs]; saveCfg(); }
  else if (d.btn) {
    const [p, fn] = d.btn.split(':');
    capture = { kind: 'btn', player: Number(p), fn };
    say(`Press the button for ${fnOf(fn).label} on player ${p}'s controller (${cancelHow}).`);
    render();
    syncPoll();
  } else if (d.clearBtn) {
    const [p, fn] = d.clearBtn.split(':');
    M.setButton(cfg, Number(p), fn, -1);
    saveCfg();
    say(`Player ${p}: ${fnOf(fn).label} has no controller button now.`);
  } else if (d.resetBtns) {
    cfg.buttons = { ...(cfg.buttons || {}) };
    delete cfg.buttons[d.resetBtns];
    saveCfg();
    say(`Player ${d.resetBtns}'s controller has the game's own buttons again.`);
  }
  else if (t.id === 'reset-keys') { cfg.keys = {}; saveCfg(); say('All keys are back to their defaults.'); }
  else if (t.id === 'close') close();
  else if (t.id === 'tab-keys' || t.id === 'tab-pads') {
    const showPads = t.id === 'tab-pads';
    $('tab-keys').setAttribute('aria-selected', String(!showPads));
    $('tab-pads').setAttribute('aria-selected', String(showPads));
    $('keys').hidden = showPads;
    $('pads').hidden = !showPads;
    render();
    syncPoll();
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.assign) {
    const v = t.value;
    cfg.pads[t.dataset.assign] = v.startsWith('id:') ? { mode: 'id', id: v.slice(3) } : { mode: v };
    saveCfg();
  } else if (t.id === 'stick') { cfg.stick = t.checked; saveCfg(); }
  else if (t.id === 'deadzone') { cfg.deadzone = Number(t.value); saveCfg(); }
});

window.addEventListener('keydown', (e) => {
  if (!capture) {
    if (embedded && e.code === 'Escape') close();
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (e.code === 'Escape') { capture = null; say('Cancelled.'); render(); syncPoll(); return; }
  if (capture.kind !== 'key') return;
  if (M.RESERVED.has(e.code)) { say(`${M.keyLabel(e.code)} stays with the browser; choose another key.`, 'warn'); return; }
  if (M.runtimeDik(e.code) === undefined) { say(`${e.code} is not a key the game can be given; choose another.`, 'warn'); return; }
  const action = capture.action;
  capture = null;
  bindKey(action, e.code);
  if (M.GAME_OTHER_KEYS[e.code]) say(`${$('msg').textContent} Note: ${M.GAME_OTHER_KEYS[e.code]}.`);
}, true);

window.addEventListener('storage', (e) => { if (e.key === M.STORAGE_KEY) { cfg = M.load(); render(); } });

document.addEventListener('visibilitychange', syncPoll);

function close() {
  if (embedded && window.parent !== window) {
    window.parent.postMessage({ type: 'mbac-page', action: 'close' }, location.origin);
    return;
  }
  if (bc) bc.postMessage({ type: 'close' });
}

if (embedded) { document.body.classList.add('embedded'); $('close').hidden = false; $('back').hidden = true; }
if (params.get('tab') === 'pads' || (phone && !params.get('tab'))) $('tab-pads').click();
render();
syncPoll();
