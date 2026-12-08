// Settings page for MELTY BLOOD Act Cadenza Ver.B:
// edits app.cfg (24 bytes, lib/appcfg.js) and browser settings (localStorage, lib/settings-store.js),
// and exports/imports settings, saves, rankings, and replays as a zip archive.

import { mountGameFs } from './lib/vfs.js';
import { describeStorageError } from './lib/opfs.js';
import { writeZip } from './lib/zip.js';
import { isPhoneLike } from './lib/touch-controls.js';
import { PORT_START_APP_CFG, parseAppCfg, buildAppCfg, portStartAppCfg } from './lib/appcfg.js';
import {
  HOST_DEFAULTS, defaultHostSettings, loadHostSettings, saveHostSettings, normalizeHostSettings, gameIsRunning, addressLanguage,
  addressWithoutLanguage,
  settingsZipFiles, parseSettingsZip, ZIP_SETTINGS_NAME,
} from './lib/settings-store.js';
import {
  applyI18n, broadcastUiLanguage, getUiLanguage, resolveUiLanguage, t, watchUiLanguage,
} from './lib/i18n.js';

const $ = (id) => document.getElementById(id);
const GUEST_DIR = 'C:\\Games\\MBACPC_EN';
const MOUNTS = [{ path: GUEST_DIR, dir: 'MBAC', userDirs: ['Replay'] }];
const APP = `${GUEST_DIR}\\app.cfg`;
const CFG = `${GUEST_DIR}\\cfg.cfg`;
const RANKING = `${GUEST_DIR}\\_Ranking.dat`;

if (isPhoneLike()) document.documentElement.classList.add('phone');
const embedded = new URLSearchParams(location.search).get('embedded') === '1' && window.parent !== window;
// A block body on purpose. Safari runs a call in tail position in module code as a proper tail
// call, which drops this page's frame: the message then reached the game page with the game page
// itself as its source, and lib/controls-host.js, which takes only the overlay's own messages,
// ignored Close (WebKit 18.5 and 27; ActCadenza GitHub issue #1).
const toGame = (action) => { window.parent.postMessage({ type: 'mbac-page', action }, location.origin); };

// Apply initial language before async storage reads so Japanese browsers never flash English.
applyI18n(document, resolveUiLanguage());

function syncEmbeddedButtons() {
  if (!embedded) return;
  const close = $('close');
  if (close) close.textContent = t('common.close');
  const save = $('save');
  if (save) {
    save.textContent = t('settings.saveRestartBtn');
    save.title = t('settings.saveRestartTitle');
  }
}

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
  close.addEventListener('click', () => toGame('close'));
  const save = $('save');
  save.setAttribute('form', 'form');
  bar.append(state, $('revert'), close, save);
  document.body.append(bar);
  syncEmbeddedButtons();
  // Delegated listener so live language switches re-rendering data-i18n-html keep the link wired.
  document.addEventListener('click', (e) => {
    const link = e.target && e.target.closest && e.target.closest('#controls-link');
    if (link) { e.preventDefault(); toGame('controls'); }
  });
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && !document.querySelector('dialog[open]')) { e.preventDefault(); toGame('close'); }
  });
}

function restartGame(text) {
  setMessage(t('settings.restarting', { text }), 'ok');
  toGame('restart');
}

let loaded = null;
let lastFiles = null;
let lastAppMeta = null;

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

// ------------------------------------------------------------ dynamic text (re-rendered on language switch)
function areaText(area) {
  if (area === 'user') return t('settings.areaUser');
  if (area === 'game') return t('settings.areaGame');
  return area || '';
}

function renderFileInfo() {
  if (lastAppMeta) {
    if (lastAppMeta.kind === 'found') {
      $('src-app').textContent = t('settings.appNoteFound', { area: areaText(lastAppMeta.area) });
    } else if (lastAppMeta.kind === 'damaged') {
      $('src-app').textContent = t('settings.appNoteDamaged', { message: lastAppMeta.message });
    } else {
      $('src-app').textContent = t('settings.appNoteMissing');
    }
  }
  if (!lastFiles) return;
  const r = lastFiles;
  const dl = $('save-summary');
  dl.textContent = '';
  const addRow = (k, v) => {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.append(dt, dd);
  };
  addRow('app.cfg', r.app ? t('settings.bytesArea', { n: r.app.data.length, area: areaText(r.app.area) }) : t('settings.notWritten'));
  addRow('cfg.cfg', r.cfg ? t('settings.bytesArea', { n: r.cfg.data.length, area: areaText(r.cfg.area) }) : t('settings.createdByGame'));
  addRow('_Ranking.dat', r.ranking ? t('settings.bytesRanking', { n: r.ranking.data.length }) : t('settings.noneYet'));
  const repCount = Object.keys(r.replays).length;
  addRow('Replay/', repCount === 0 ? t('settings.empty') : repCount === 1 ? t('settings.replaysOne') : t('settings.replaysMany', { n: repCount }));
}

function applyPageLanguage(lang) {
  applyI18n(document, lang);
  syncEmbeddedButtons();
  renderFileInfo();
  updateDirty();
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
      language: $('language').value,
    }),
  };
}

function writeForm(s) {
  if (s.screenMode !== undefined) setRadio('screenMode', s.screenMode);
  if (s.colorDepth !== undefined) setRadio('colorDepth', s.colorDepth);
  if (s.textureColorDepth !== undefined) setRadio('textureColorDepth', s.textureColorDepth);
  if (s.frameRate !== undefined) $('gameSpeed').value = String(Math.round(s.frameRate));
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
    $('language').value = h.language;
    if (loaded && h.language && h.language !== getUiLanguage()) applyPageLanguage(h.language);
  }
  updateDirty();
}

function sameState(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

function updateDirty() {
  if (!loaded) return;
  const dirty = !sameState(readForm(), loaded.state);
  $('save').disabled = !dirty;
  $('revert').disabled = !dirty;
  if ($('bar-state')) $('bar-state').textContent = dirty ? t('settings.unsaved') : t('settings.noChanges');
  $('volume-out').textContent = `${$('volume').value} %`;
}

// ------------------------------------------------------------ loading
async function load() {
  const r = await withUserFs(async (fs) => ({
    app: await readFile(fs, APP),
    cfg: await readFile(fs, CFG),
    ranking: await readFile(fs, RANKING),
    replays: await listReplayFiles(fs),
  }));
  const host = loadHostSettings();
  // With ?lang= in the address the form starts from that language, which is the one the page is
  // shown in: the select and the page never disagree. Over a game started with ?lang=, that is
  // the language the game runs in: "Save and restart" restarts without the ?lang=
  // (lib/controls-host.js), and saving something else must not change the language on the way.
  if (addressLanguage(location.search)) host.language = addressLanguage(location.search);
  let app = null;
  if (r.app) {
    try { app = parseAppCfg(r.app.data); lastAppMeta = { kind: 'found', area: r.app.area }; }
    catch (e) { lastAppMeta = { kind: 'damaged', message: e.message }; }
  } else {
    lastAppMeta = { kind: 'missing' };
  }
  lastFiles = r;
  const shown = app || { ...PORT_START_APP_CFG };

  const screenMode = host.screenMode === 'fullscreen' ? 'fullscreen' : shown.screenMode;
  const frameRate = host.gameSpeed !== HOST_DEFAULTS.gameSpeed ? host.gameSpeed : shown.frameRate;
  const state = {
    screenMode,
    colorDepth: shown.colorDepth,
    textureColorDepth: shown.textureColorDepth,
    frameRate,
    host: { ...host, screenMode, gameSpeed: Math.round(frameRate) },
  };
  loaded = { appParsed: app, state };
  writeForm(state);
  applyPageLanguage(state.host.language);
  loaded.state = readForm();
  updateDirty();
  return loaded.state;
}

// ------------------------------------------------------------ saving
const NO_STORAGE_CODE = 'MBAC_NO_STORAGE';

// Once this page has saved a language, that one is the one to show: a ?lang= goes from the
// address (as it goes from the game's on "Save and restart"), or the form would start from it
// again on the reload that follows and show it in place of what was just saved or reset.
function dropAddressLanguage() {
  const href = addressWithoutLanguage(location.href);
  if (!href) return;
  try { history.replaceState(history.state, '', href); } catch { /* the address stays */ }
}

function needStorage(fs) {
  if (!fs.persistent) {
    const err = new Error(t('settings.noStorage'));
    err.code = NO_STORAGE_CODE;
    throw err;
  }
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
  if (!$('gameSpeed').checkValidity()) throw new Error(t('settings.speedInvalid'));
  const bytes = buildAppCfg(s, loaded && loaded.appParsed);
  try {
    await withUserFs((fs) => writeAppCfg(fs, bytes));
  } catch (e) {
    if (e.code !== NO_STORAGE_CODE) throw e;
    saveHostSettings(s.host);
    broadcastUiLanguage(s.host.language);
    throw new Error(t('settings.noStorageLocalSaved', { reason: t('settings.noStorage') }));
  }
  saveHostSettings(s.host);
  broadcastUiLanguage(s.host.language);
  if (embedded) { restartGame(t('settings.saved')); return; }
  dropAddressLanguage();
  await load();
  const running = await warnIfRunning();
  setMessage(`${t('settings.savedStandalone')}${running ? t('settings.savedRunningWarn') : ''}`, running ? 'error' : 'ok');
}

async function reset() {
  const bytes = portStartAppCfg();
  await withUserFs((fs) => writeAppCfg(fs, bytes));
  const def = defaultHostSettings();
  saveHostSettings(def); // this device's defaults: a phone's differ from a desktop's
  broadcastUiLanguage(def.language);
  applyPageLanguage(def.language);
  if (embedded) { restartGame(t('settings.defaultsRestored')); return; }
  dropAddressLanguage();
  await load();
  setMessage(t('settings.defaultsRestoredStandalone'), 'ok');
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
  if (z.host) {
    saveHostSettings(z.host);
    broadcastUiLanguage(z.host.language);
    if (!embedded) dropAddressLanguage();
  }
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
  form.addEventListener('change', (ev) => {
    if (ev.target && ev.target.id === 'language') {
      applyPageLanguage(ev.target.value);
    } else {
      updateDirty();
    }
  });
  form.addEventListener('invalid', (ev) => {
    const label = ev.target.id === 'gameSpeed' ? t('settings.speedInvalid') : ev.target.validationMessage;
    setMessage(t('settings.couldNotSave', { reason: label }), 'error');
  }, true);
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    save().catch((e) => setMessage(t('settings.couldNotSave', { reason: describeStorageError(e) }), 'error'));
  });
  $('revert').addEventListener('click', () => { writeForm(loaded.state); setMessage(''); });
  $('reset').addEventListener('click', async () => {
    if (!(await confirmDialog(t('settings.confirmResetText'), t('settings.confirmResetOk')))) return;
    reset().catch((e) => setMessage(t('settings.couldNotReset', { reason: describeStorageError(e) }), 'error'));
  });
  $('export').addEventListener('click', async () => {
    try {
      const zip = await exportZip();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      a.download = `meltyblood-mbac-saves-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (e) { setMessage(t('settings.couldNotExport', { reason: describeStorageError(e) }), 'error'); }
  });
  $('import').addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    try {
      const done = await importZip(new Uint8Array(await f.arrayBuffer()));
      const msg = t('settings.imported', { items: done.join(', '), name: f.name });
      if (embedded) restartGame(msg);
      else setMessage(msg, 'ok');
    } catch (e) { setMessage(t('settings.couldNotImport', { name: f.name, reason: e.message }), 'error'); }
  });
  window.addEventListener('focus', () => warnIfRunning().catch(() => {}));
  // The saved language changed in another tab, and lib/i18n.js has already put the page's fixed
  // text into it. The form follows, unless its own language choice is an unsaved change: then
  // the page goes back to that choice. Other unsaved changes stay as they are either way, and
  // what counts as saved is the new language, so a later Save does not write the old one back.
  watchUiLanguage((lang) => {
    const select = $('language');
    const ownChoice = !!loaded && select.value !== loaded.state.host.language;
    if (loaded) loaded.state.host.language = lang;
    if (!ownChoice) select.value = lang;
    applyPageLanguage(select.value);
  });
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
