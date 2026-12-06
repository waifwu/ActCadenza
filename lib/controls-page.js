// The controls page (controls.html) for MELTY BLOOD Act Cadenza Ver.B:
// keyboard bindings for both players and host-side controller assignment, stick/deadzone,
// non-standard D-pad mapping, and which controller button does what (lib/controls-model.js,
// localStorage). The game's own button layout is set in the exe's Startup Menu, which the port
// does not show, so the buttons chosen here are rearranged by the game page before the game
// reads them (padRemapper); the game's cfg.cfg is not changed.

import * as M from './controls-model.js';
import { isPhoneLike } from './touch-controls.js';
import {
  applyI18n, dirName, resolveUiLanguage, stdButtonName, t, watchUiLanguage,
} from './i18n.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const embedded = params.get('embedded') === '1';
const phone = isPhoneLike();
if (phone) document.documentElement.classList.add('phone');
applyI18n(document, resolveUiLanguage());
const cancelHow = () => (phone ? t('controls.cancelTap') : t('controls.cancelEsc'));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

let cfg = M.load();
let capture = null; // { kind: 'key', action } | { kind: 'dir', player, d } | { kind: 'btn', player, fn }
const bc = (() => { try { return new BroadcastChannel(M.CHANNEL); } catch { return null; } })();

function say(text, kind = '') { const m = $('msg'); m.textContent = text; m.className = `note ${kind}`; }

// ------------------------------------------------------------ localized labels
const DIR_LABEL_KEY = { UP: 'common.dirUp', DOWN: 'common.dirDown', LEFT: 'common.dirLeft', RIGHT: 'common.dirRight' };
const OTHER_KEY_I18N = { F12: 'controls.otherF12', Escape: 'controls.otherEsc' };

function fnLabel(f) {
  return f.id === 'PAUSE' ? t('common.pause') : f.label;
}

function conflictText(p) {
  const joinActs = () => p.actions.join(t('controls.and'));
  if (p.code === 'no-key') return t('controls.conflictNoKey', { action: p.actions[0] });
  if (p.code === 'dup') return t('controls.conflictDup', { key: M.keyLabel(p.key), actions: joinActs() });
  if (p.code === 'reserved') return t('controls.conflictReserved', { key: M.keyLabel(p.key) });
  if (p.code === 'enter') return t('controls.conflictEnter', { actions: joinActs() });
  if (p.code === 'same-pad') return t('controls.conflictSamePad');
  return p.text;
}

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
    ? t('controls.boundSwap', { action, key: M.keyLabel(code), other: swapped, handed: handed ? M.keyLabel(handed) : t('common.noKeyLower') })
    : t('controls.bound', { action, key: M.keyLabel(code) }));
}

const DIR_DEG = { UP: -90, DOWN: 90, LEFT: 180, RIGHT: 0, ArrowUp: -90, ArrowDown: 90, ArrowLeft: 180, ArrowRight: 0 };
const arrSvg = (deg, title = '') => `<svg class="mb-arr"${deg ? ` style="--r:${deg}deg"` : ''}${title ? ` aria-label="${esc(title)}"` : ' aria-hidden="true"'}><use href="#mb-arr"/></svg>`;
const btnHtml = (ch) => `<span class="mb-btn ${ch.toLowerCase()}">${ch}</span>`;

function actionHtml(id, label) {
  if (Object.hasOwn(DIR_DEG, id)) return `<span class="act-in">${arrSvg(DIR_DEG[id])}<span>${esc(DIR_LABEL_KEY[id] ? t(DIR_LABEL_KEY[id]) : label)}</span></span>`;
  if (/^[ABCDQ]$/.test(label)) return `<span class="act-in">${btnHtml(label)}</span>`;
  if (id === 'D2') return `<span class="act-in"><span class="mb-combo">${btnHtml('A')}<span class="mb-plus">+</span>${btnHtml('D')}</span><span class="muted">${esc(t('play.roleThrow'))}</span></span>`;
  return esc(label);
}

/** A controller function as the keyboard table shows its buttons: A, A+B+C, or a word. */
function fnHtml(f) {
  const parts = f.label.split('+');
  if (!parts.every((x) => /^[ABCDQ]$/.test(x))) return esc(fnLabel(f));
  if (parts.length === 1) return `<span class="act-in">${btnHtml(f.label)}</span>`;
  return `<span class="act-in"><span class="mb-combo">${parts.map(btnHtml).join('<span class="mb-plus">+</span>')}</span></span>`;
}

function buttonLabel(b, g) {
  if (b < 0) return t('controls.noButton');
  const std = g && g.mapping === 'standard' ? stdButtonName(b) : null;
  return std ? t('controls.buttonNStd', { n: b + 1, std }) : t('controls.buttonN', { n: b + 1 });
}

function keyListHtml(ks) {
  if (!ks.length) return esc(t('common.noKeyLower'));
  return ks.map((k) => (Object.hasOwn(DIR_DEG, k) ? arrSvg(DIR_DEG[k], M.keyLabel(k)) : esc(M.keyLabel(k)))).join(', ');
}

function keyRow(action, label) {
  const ks = M.keysOf(cfg, action);
  const isDefault = !Object.prototype.hasOwnProperty.call(cfg.keys, action);
  const cap = capture && capture.kind === 'key' && capture.action === action;
  const bad = conflictSet.has(action);
  const id = action.includes('.') ? action.split('.')[1] : action;
  return `<tr><td class="act">${actionHtml(id, label)}</td><td><button type="button" class="bind${cap ? ' capturing' : ''}${bad ? ' conflict' : ''}${isDefault ? '' : ' changed'}" data-key="${action}">${cap ? esc(t('controls.pressKey')) : keyListHtml(ks)}</button></td>
    <td><button type="button" class="secondary small" data-clear="${action}" title="${esc(t('controls.clearKeyTitle'))}">${esc(t('common.clear'))}</button></td></tr>`;
}

let conflictSet = new Set();
function renderKeys() {
  const problems = M.conflicts(cfg);
  conflictSet = new Set(problems.filter((p) => p.level === 'error').flatMap((p) => p.actions));
  $('key-players').innerHTML = [1, 2].map((p) => `<div><h3>${esc(t(p === 1 ? 'common.player1' : 'common.player2'))}</h3><table><tbody>${M.ACTIONS.map((a) => keyRow(`P${p}.${a.id}`, a.label)).join('')}</tbody></table>
    <div class="row"><button type="button" class="secondary small" data-reset-keys="${p}">${esc(t('controls.playerDefaults', { p }))}</button></div></div>`).join('');
  $('key-global').innerHTML = keyRow('PAUSE', t('controls.pauseBoth'));
  $('problems').innerHTML = problems.map((p) => `<li class="${p.level}">${esc(conflictText(p))}</li>`).join('');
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
  if (!g) return t('controls.noController');
  const d = dirsOf(g, p);
  const num = d.down ? (d.left ? 1 : d.right ? 3 : 2) : d.up ? (d.left ? 7 : d.right ? 9 : 8) : d.left ? 4 : d.right ? 6 : 5;
  const held = [];
  for (let i = 0; i < Math.min(g.buttons.length, 16); i++) {
    if (g.mapping === 'standard' && i >= 12 && i <= 15) continue;
    if (pressed(g.buttons[i])) held.push(`B${i + 1}`);
  }
  return t('controls.liveDir', { num, held: held.length ? `, ${held.join(' ')}` : '' });
}

function renderPads() {
  const list = pads();
  lastCount = list.length;
  const who = assignment(list);
  $('pad-list').innerHTML = list.length ? list.map((g) => {
    const p = who[1] === g ? t('controls.whoP1') : who[2] === g ? t('controls.whoP2') : t('controls.whoUnused');
    const info = t('controls.padInfo', {
      layout: g.mapping === 'standard' ? t('controls.stdLayout') : t('controls.nonStdLayout'),
      buttons: g.buttons.length,
      axes: g.axes.length,
      who: p,
    });
    return `<li><b>${esc(g.id)}</b> <span class="muted">${esc(info)}</span></li>`;
  }).join('') : `<li class="muted">${esc(t('controls.noneDot'))}</li>`;
  const ids = [...new Set(list.map((g) => g.id))];
  $('pad-players').innerHTML = [1, 2].map((p) => {
    const pc = cfg.pads[p];
    const opts = [['auto', t('controls.nextFreePad')], ['none', t('controls.noneKeyboardOnly')], ...ids.map((id) => [`id:${id}`, id])];
    if (pc.mode === 'id' && pc.id && !ids.includes(pc.id)) opts.push([`id:${pc.id}`, t('controls.notConnected', { id: pc.id })]);
    const cur = pc.mode === 'id' ? `id:${pc.id}` : pc.mode;
    const g = who[p];
    const dirs = cfg.dirs[p] || {};
    const dirRows = ['up', 'down', 'left', 'right'].map((d) => {
      const cap = capture && capture.kind === 'dir' && capture.player === p && capture.d === d;
      const srcs = (dirs[d] || []).map((s) => (s[0] === 'b'
        ? t('controls.buttonNLower', { n: parseInt(s.slice(1), 10) + 1 })
        : t('controls.axisN', { n: parseInt(s.slice(1), 10) + 1, sign: s.endsWith('-') ? '−' : '+' })));
      return `<button type="button" class="bind small${cap ? ' capturing' : ''}" data-dir="${p}:${d}">${cap ? esc(t('controls.pressShort')) : `${esc(dirName(d))}: ${esc(srcs.join(', ') || t('controls.automaticLower'))}`}</button>`;
    }).join(' ');
    const btnRows = M.PAD_FUNCTIONS.map((f) => {
      const b = M.buttonOf(cfg, p, f.id);
      const cap = capture && capture.kind === 'btn' && capture.player === p && capture.fn === f.id;
      return `<tr><td class="act">${fnHtml(f)}</td><td><button type="button" class="bind${cap ? ' capturing' : ''}${b === f.slot ? '' : ' changed'}" data-btn="${p}:${f.id}">${cap ? esc(t('controls.pressBtn')) : esc(buttonLabel(b, g))}</button></td>
        <td><button type="button" class="secondary small" data-clear-btn="${p}:${f.id}" title="${esc(t('controls.clearBtnTitle'))}">${esc(t('common.clear'))}</button></td></tr>`;
    }).join('');
    return `<div><h3>${esc(t(p === 1 ? 'common.player1' : 'common.player2'))}</h3>
      <div class="row"><label>${esc(t('controls.controllerLabel'))} <select data-assign="${p}">${opts.map(([v, label]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label></div>
      <p class="live" id="live-${p}">${esc(liveText(g, p))}</p>
      <h4>${esc(t('controls.buttonsHeading'))}</h4>
      <table><tbody>${btnRows}</tbody></table>
      <div class="row"><button type="button" class="secondary small" data-reset-btns="${p}">${esc(t('controls.playerDefaultBtns', { p }))}</button></div>
      <details><summary>${esc(t('controls.nonStdDpad'))}</summary><p class="note">${esc(t('controls.nonStdDpadNote'))}</p>
      <div class="row">${dirRows}</div><button type="button" class="secondary small" data-clear-dirs="${p}">${esc(t('controls.automatic'))}</button></details></div>`;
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
  const src = what.button !== undefined
    ? t('controls.buttonNLower', { n: what.button + 1 })
    : t('controls.axisN', { n: what.axis + 1, sign: what.sign });
  say(t('controls.boundDir', { p: c.player, dir: dirName(c.d), src }));
}

const fnOf = (id) => M.PAD_FUNCTIONS.find((f) => f.id === id);
const buttonText = (b) => (b < 0 ? t('controls.noButton') : t('controls.buttonNLower', { n: b + 1 }));

function onPadButton(b) {
  const c = capture;
  capture = null;
  const { other, handed } = M.setButton(cfg, c.player, c.fn, b);
  saveCfg();
  say(other
    ? t('controls.boundBtnSwap', { p: c.player, fn: fnLabel(fnOf(c.fn)), btn: buttonText(b), other: fnLabel(fnOf(other)), handed: buttonText(handed) })
    : t('controls.boundBtn', { p: c.player, fn: fnLabel(fnOf(c.fn)), btn: buttonText(b) }));
}

// ------------------------------------------------------------ events
document.addEventListener('click', (e) => {
  const target = e.target.closest('button, input');
  if (!target) return;
  const d = target.dataset;
  if (target.classList.contains('capturing')) { capture = null; say(t('controls.cancelled')); render(); syncPoll(); return; }
  if (d.key) {
    capture = { kind: 'key', action: d.key };
    say(phone ? t('controls.promptKeyPhone', { action: d.key, cancel: cancelHow() }) : t('controls.promptKeyDesk', { action: d.key }));
    render();
  } else if (d.clear) { cfg.keys[d.clear] = []; saveCfg(); say(t('controls.clearedKey', { action: d.clear })); }
  else if (d.resetKeys) { for (const k of Object.keys(cfg.keys)) if (k.startsWith(`P${d.resetKeys}.`)) delete cfg.keys[k]; saveCfg(); say(t('controls.resetPlayerKeys', { p: d.resetKeys })); }
  else if (d.dir) { const [p, dd] = d.dir.split(':'); capture = { kind: 'dir', player: Number(p), d: dd }; say(t('controls.promptDir', { dir: dirName(dd), cancel: cancelHow() })); render(); syncPoll(); }
  else if (d.clearDirs) { delete cfg.dirs[d.clearDirs]; saveCfg(); }
  else if (d.btn) {
    const [p, fn] = d.btn.split(':');
    capture = { kind: 'btn', player: Number(p), fn };
    say(t('controls.promptBtn', { fn: fnLabel(fnOf(fn)), p, cancel: cancelHow() }));
    render();
    syncPoll();
  } else if (d.clearBtn) {
    const [p, fn] = d.clearBtn.split(':');
    M.setButton(cfg, Number(p), fn, -1);
    saveCfg();
    say(t('controls.clearedBtn', { p, fn: fnLabel(fnOf(fn)) }));
  } else if (d.resetBtns) {
    cfg.buttons = { ...(cfg.buttons || {}) };
    delete cfg.buttons[d.resetBtns];
    saveCfg();
    say(t('controls.resetPlayerBtns', { p: d.resetBtns }));
  }
  else if (target.id === 'reset-keys') { cfg.keys = {}; saveCfg(); say(t('controls.resetAllDone')); }
  else if (target.id === 'close') close();
  else if (target.id === 'tab-keys' || target.id === 'tab-pads') {
    const showPads = target.id === 'tab-pads';
    $('tab-keys').setAttribute('aria-selected', String(!showPads));
    $('tab-pads').setAttribute('aria-selected', String(showPads));
    $('keys').hidden = showPads;
    $('pads').hidden = !showPads;
    render();
    syncPoll();
  }
});

document.addEventListener('change', (e) => {
  const target = e.target;
  if (target.dataset.assign) {
    const v = target.value;
    cfg.pads[target.dataset.assign] = v.startsWith('id:') ? { mode: 'id', id: v.slice(3) } : { mode: v };
    saveCfg();
  } else if (target.id === 'stick') { cfg.stick = target.checked; saveCfg(); }
  else if (target.id === 'deadzone') { cfg.deadzone = Number(target.value); saveCfg(); }
});

window.addEventListener('keydown', (e) => {
  if (!capture) {
    if (embedded && e.code === 'Escape') close();
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (e.code === 'Escape') { capture = null; say(t('controls.cancelled')); render(); syncPoll(); return; }
  if (capture.kind !== 'key') return;
  if (M.RESERVED.has(e.code)) { say(t('controls.reservedKey', { key: M.keyLabel(e.code) }), 'warn'); return; }
  if (M.runtimeDik(e.code) === undefined) { say(t('controls.unmappedKey', { code: e.code }), 'warn'); return; }
  const action = capture.action;
  capture = null;
  bindKey(action, e.code);
  if (M.GAME_OTHER_KEYS[e.code]) {
    const note = OTHER_KEY_I18N[e.code] ? t(OTHER_KEY_I18N[e.code]) : M.GAME_OTHER_KEYS[e.code];
    say(t('controls.otherKeyNote', { msg: $('msg').textContent, note }));
  }
}, true);

window.addEventListener('storage', (e) => { if (e.key === M.STORAGE_KEY) { cfg = M.load(); render(); } });
watchUiLanguage(() => render());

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
