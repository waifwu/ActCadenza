// Settings page for MELTY BLOOD Act Cadenza Ver.B:
// edits app.cfg (24 bytes, lib/appcfg.js) and browser settings (localStorage, lib/settings-store.js),
// and exports/imports settings, saves, rankings, and replays as a zip archive.

import { mountGameFs } from './lib/vfs.js';
import { describeStorageError } from './lib/opfs.js';
import { writeZip } from './lib/zip.js';
import { isPhoneLike } from './lib/touch-controls.js';
import { PORT_START_APP_CFG, parseAppCfg, buildAppCfg, portStartAppCfg } from './lib/appcfg.js';
import {
  HOST_DEFAULTS, defaultHostSettings, loadHostSettings, saveHostSettings, normalizeHostSettings, gameIsRunning,
  settingsZipFiles, parseSettingsZip, ZIP_SETTINGS_NAME,
} from './lib/settings-store.js';

const $ = (id) => document.getElementById(id);
const GUEST_DIR = 'C:\\Games\\MBACPC_EN';
const MOUNTS = [{ path: GUEST_DIR, dir: 'MBAC', userDirs: ['Replay'] }];
const APP = `${GUEST_DIR}\\app.cfg`;
const CFG = `${GUEST_DIR}\\cfg.cfg`;
const RANKING = `${GUEST_DIR}\\_Ranking.dat`;

if (isPhoneLike()) document.documentElement.classList.add('phone');
const embedded = new URLSearchParams(location.search).get('embedded') === '1' && window.parent !== window;
const toGame = (action) => window.parent.postMessage({ type: 'mbac-page', action }, location.origin);

function setupEmbedded() {
  document.body.classList.add('embedded', 'has-bar');
  $('nav').hidden = true;
  $('embedded-note').hidden = false;
  const bar = document.createElement('div');
  bar.className = 'popup-bar';
  const state = document.createElement('p');
  state.className = 'grow';
  state.id = 'bar-state';
  const close = document.createElement('button');
  close.type = 'button';
  close.id = 'close';
  close.className = 'secondary';
  close.textContent = 'Close';
  close.addEventListener('click', () => toGame('close'));
  const save = $('save');
  save.textContent = 'Save and restart';
  save.title = 'Save, then restart the game with these settings';
  save.setAttribute('form', 'form');
  bar.append(state, $('revert'), close, save);
  document.body.append(bar);
  $('controls-link').addEventListener('click', (e) => { e.preventDefault(); toGame('controls'); });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && !document.querySelector('dialog[open]')) { e.preventDefault(); toGame('close'); }
  });
}

function restartGame(text) {
  setMessage(`${text} Restarting the game…`, 'ok');
  toGame('restart');
}

let loaded = null;

function setMessage(text, kind = '') {
  const m = $('message');
  m.hidden = !text;
  m.textContent = text || '';
  m.className = `banner ${kind}`;
}

async function withUserFs(fn) {
  const fs = await mountGameFs({ mounts: MOUNTS, cwd: GUEST_DIR, requireComplete: false, autoFlushMs: null, cacheBytes: 0 });
  try { return await fn(fs); } finally { await fs.unmount(); }
}

async function readFile(fs, path) {
  const st = fs.stat(path);
  if (!st || st.isDir) return null;
  return { area: st.area, data: await fs.readAt(path, 0, st.size) };
}

async function listReplayFiles(fs) {
  const out = {};
  const walk = async (winDir, relPrefix) => {
    let entries;
    try { entries = fs.list(winDir); } catch { return; }
    for (const e of entries) {
      if (e.area !== 'user') continue;
      const winPath = `${winDir}\\${e.name}`;
      const relPath = `${relPrefix}/${e.name}`;
      if (e.isDir) await walk(winPath, relPath);
      else out[relPath] = await fs.readAt(winPath, 0, e.size);
    }
  };
  await walk(`${GUEST_DIR}\\Replay`, 'Replay');
  return out;
}

// ------------------------------------------------------------ form <-> state
const radio = (name) => { const r = document.querySelector(`input[name="${name}"]:checked`); return r ? r.value : null; };
const setRadio = (name, value) => { for (const r of document.querySelectorAll(`input[name="${name}"]`)) r.checked = r.value === String(value); };

function readForm() {
  const rate = Number($('gameSpeed').value);
  return {
    screenMode: radio('screenMode'),
    colorDepth: radio('colorDepth') ? Number(radio('colorDepth')) : 32,
    textureColorDepth: radio('textureColorDepth') ? Number(radio('textureColorDepth')) : 32,
    frameRate: Number.isFinite(rate) ? rate : 60,
    cpuPriority: $('cpuPriority').checked,
    noFpsTitle: $('noFpsTitle').checked,
    noPreload: $('noPreload').checked,
    host: normalizeHostSettings({
      scale: $('scale').value,
      scaling: $('scaling').value,
      sound: $('sound').checked,
      volume: Number($('volume').value) / 100,
      audioLatency: Number($('audioLatency').value),
      gameSpeed: rate,
      screenMode: radio('screenMode'),
      mouse: $('mouse').checked,
      lowLatency: $('lowLatency').checked,
    }),
  };
}

function writeForm(s) {
  if (s.screenMode !== undefined) setRadio('screenMode', s.screenMode);
  if (s.colorDepth !== undefined) setRadio('colorDepth', s.colorDepth);
  if (s.textureColorDepth !== undefined) setRadio('textureColorDepth', s.textureColorDepth);
  if (s.frameRate !== undefined) $('gameSpeed').value = String(Math.round(s.frameRate));
  if (s.cpuPriority !== undefined) $('cpuPriority').checked = !!s.cpuPriority;
  if (s.noFpsTitle !== undefined) $('noFpsTitle').checked = !!s.noFpsTitle;
  if (s.noPreload !== undefined) $('noPreload').checked = !!s.noPreload;
  if (s.host) {
    const h = { ...readForm().host, ...s.host };
    $('scale').value = h.scale;
    $('scaling').value = h.scaling;
    $('sound').checked = h.sound;
    $('volume').value = String(Math.round(h.volume * 100));
    $('volume-out').textContent = `${Math.round(h.volume * 100)} %`;
    $('audioLatency').value = String(h.audioLatency);
    if (s.frameRate === undefined) $('gameSpeed').value = String(h.gameSpeed);
    $('mouse').checked = !!h.mouse;
    $('lowLatency').checked = !!h.lowLatency;
  }
  updateDirty();
}

function sameState(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function updateDirty() {
  if (!loaded) return;
  const dirty = !sameState(readForm(), loaded.state);
  $('save').disabled = !dirty;
  $('revert').disabled = !dirty;
  if ($('bar-state')) $('bar-state').textContent = dirty ? 'Unsaved changes' : 'No changes';
  $('volume-out').textContent = `${$('volume').value} %`;
}

// ------------------------------------------------------------ loading
const AREA_TEXT = { user: 'saved in this browser', game: 'from the game bundle' };

async function load() {
  const r = await withUserFs(async (fs) => ({
    app: await readFile(fs, APP),
    cfg: await readFile(fs, CFG),
    ranking: await readFile(fs, RANKING),
    replays: await listReplayFiles(fs),
  }));
  const host = loadHostSettings();
  let app = null, appNote;
  if (r.app) {
    try { app = parseAppCfg(r.app.data); appNote = `app.cfg ${AREA_TEXT[r.app.area] || ''}.`; }
    catch (e) { appNote = `app.cfg is damaged (${e.message}); defaults shown.`; }
  } else {
    appNote = 'No app.cfg yet: these are the port defaults (windowed, 32-bit colour and textures, 60 fps). Saving writes app.cfg.';
  }
  const shown = app || { ...PORT_START_APP_CFG };
  $('src-app').textContent = appNote;

  const dl = $('save-summary');
  dl.textContent = '';
  const addRow = (k, v) => {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  };
  addRow('app.cfg', r.app ? `${r.app.data.length} bytes (${AREA_TEXT[r.app.area] || r.app.area})` : 'not written yet');
  addRow('cfg.cfg', r.cfg ? `${r.cfg.data.length} bytes (${AREA_TEXT[r.cfg.area] || r.cfg.area})` : 'created by the game on first save');
  addRow('_Ranking.dat', r.ranking ? `${r.ranking.data.length} bytes (survival rankings)` : 'none yet');
  const repCount = Object.keys(r.replays).length;
  addRow('Replay/', repCount ? `${repCount} replay file${repCount === 1 ? '' : 's'}` : 'empty');

  const screenMode = host.screenMode === 'fullscreen' ? 'fullscreen' : shown.screenMode;
  const frameRate = host.gameSpeed !== HOST_DEFAULTS.gameSpeed ? host.gameSpeed : shown.frameRate;
  const state = {
    screenMode,
    colorDepth: shown.colorDepth,
    textureColorDepth: shown.textureColorDepth,
    frameRate,
    cpuPriority: shown.cpuPriority,
    noFpsTitle: shown.noFpsTitle,
    noPreload: shown.noPreload,
    host: { ...host, screenMode, gameSpeed: Math.round(frameRate) },
  };
  loaded = { appParsed: app, state };
  writeForm(state);
  loaded.state = readForm();
  updateDirty();
  return loaded.state;
}

// ------------------------------------------------------------ saving
const NO_STORAGE = 'this window gives the page no storage (a private window, or a page not opened from https or localhost), so the game\u2019s files cannot be kept';

function needStorage(fs) {
  if (!fs.persistent) throw new Error(NO_STORAGE);
}

async function writeAppCfg(fs, appBytes) {
  needStorage(fs);
  fs.writeFile(APP, appBytes);
  await fs.flush();
}

async function warnIfRunning() {
  if (embedded) { $('running').hidden = true; return false; }
  const running = await gameIsRunning();
  $('running').hidden = !running;
  return running;
}

async function save() {
  const s = readForm();
  if (!$('gameSpeed').checkValidity()) throw new Error('Game speed must be a whole number from 30 to 180.');
  const bytes = buildAppCfg(s, loaded && loaded.appParsed);
  try {
    await withUserFs((fs) => writeAppCfg(fs, bytes));
  } catch (e) {
    if (e.message !== NO_STORAGE) throw e;
    saveHostSettings(s.host);
    throw new Error(`${NO_STORAGE}. Browser display/sound settings were saved locally`);
  }
  saveHostSettings(s.host);
  if (embedded) { restartGame('Saved.'); return; }
  await load();
  const running = await warnIfRunning();
  setMessage(`Saved. Act Cadenza uses these settings on its next start.${running ? ' Close the running game tab first, or it may overwrite its files.' : ''}`, running ? 'error' : 'ok');
}

async function reset() {
  const bytes = portStartAppCfg();
  await withUserFs((fs) => writeAppCfg(fs, bytes));
  saveHostSettings(defaultHostSettings()); // this device's defaults: a phone's differ from a desktop's
  if (embedded) { restartGame('Defaults restored.'); return; }
  await load();
  setMessage('Defaults restored and saved. cfg.cfg, _Ranking.dat and saved replays were kept.', 'ok');
}

async function currentFiles() {
  return withUserFs(async (fs) => {
    const a = await readFile(fs, APP);
    const c = await readFile(fs, CFG);
    const r = await readFile(fs, RANKING);
    const reps = await listReplayFiles(fs);
    return {
      'app.cfg': a ? a.data : null,
      'cfg.cfg': c ? c.data : null,
      '_Ranking.dat': r ? r.data : null,
      ...reps,
    };
  });
}

async function exportZip() {
  return writeZip(settingsZipFiles(await currentFiles(), loadHostSettings()));
}

async function importZip(bytes) {
  const z = await parseSettingsZip(bytes);
  const names = Object.keys(z.files);
  if (names.length) {
    await withUserFs(async (fs) => {
      needStorage(fs);
      for (const rel of names) {
        const parts = rel.split('/');
        let cur = GUEST_DIR;
        for (let i = 0; i < parts.length - 1; i++) {
          cur = `${cur}\\${parts[i]}`;
          try { fs.mkdir(cur); } catch { /* already exists */ }
        }
        fs.writeFile(`${GUEST_DIR}\\${rel.replace(/\//g, '\\')}`, z.files[rel]);
      }
      await fs.flush();
    });
  }
  if (z.host) saveHostSettings(z.host);
  await load();
  return [...names, ...(z.host ? [ZIP_SETTINGS_NAME] : [])];
}

function confirmDialog(text, okLabel) {
  const d = $('confirm');
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = okLabel;
  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => {
    const ok = d.returnValue === 'ok';
    d.returnValue = '';
    res(ok);
  }, { once: true }));
}

// ------------------------------------------------------------ wiring
async function init() {
  if (embedded) setupEmbedded();
  const form = $('form');
  form.addEventListener('input', updateDirty);
  form.addEventListener('change', updateDirty);
  form.addEventListener('invalid', (ev) => {
    const label = ev.target.id === 'gameSpeed' ? 'Game speed must be a whole number from 30 to 180' : ev.target.validationMessage;
    setMessage(`Could not save: ${label}.`, 'error');
  }, true);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    save().catch((e) => setMessage(`Could not save: ${describeStorageError(e)}`, 'error'));
  });
  $('revert').addEventListener('click', () => { writeForm(loaded.state); setMessage(''); });
  $('reset').addEventListener('click', async () => {
    if (!(await confirmDialog('Reset app.cfg and browser settings to their defaults? cfg.cfg, _Ranking.dat and saved replays are kept.', 'Reset'))) return;
    reset().catch((e) => setMessage(`Could not reset: ${describeStorageError(e)}`, 'error'));
  });
  $('export').addEventListener('click', async () => {
    try {
      const zip = await exportZip();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      a.download = `meltyblood-mbac-saves-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (e) { setMessage(`Could not export: ${describeStorageError(e)}`, 'error'); }
  });
  $('import').addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    try {
      const done = await importZip(new Uint8Array(await f.arrayBuffer()));
      if (embedded) restartGame(`Imported ${done.join(', ')} from ${f.name}.`);
      else setMessage(`Imported ${done.join(', ')} from ${f.name}.`, 'ok');
    } catch (e) { setMessage(`Could not import ${f.name}: ${e.message}`, 'error'); }
  });
  window.addEventListener('focus', () => warnIfRunning().catch(() => {}));
  await load();
  await warnIfRunning();
  document.documentElement.dataset.ready = '1';
}

window.mbSettings = {
  load, save, reset, exportZip, importZip, files: currentFiles,
  get state() { return readForm(); },
  set(partial) { writeForm(partial); return readForm(); },
};

init().catch((e) => setMessage(describeStorageError(e), 'error'));
