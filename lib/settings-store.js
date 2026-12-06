// Settings that belong to this browser port of MELTY BLOOD Act Cadenza: canvas size and scaling,
// sound on/off, master volume, audio latency, game speed (30-180 fps), full-screen preference,
// optional mouse menu controls, and the language of the game's text (Japanese to start with where
// the browser's first language is Japanese). Kept in localStorage under its own namespace (mbac.*).

import { readZip, ZipError } from './zip.js';
import { APP_CFG_SIZE, CFG_SIZE, parseAppCfg } from './appcfg.js';

export const STORAGE_KEY = 'mbac.settings.v1';
export const ZIP_SETTINGS_NAME = 'mbac-settings.json';
export const GAME_LOCK = 'mbac-game-running';

export const HOST_DEFAULTS = Object.freeze({
  scale: 'fit',        // 'fit' or '1'..'4' (x 640x480)
  scaling: 'upscale',  // SCALINGS: how the 640x480 picture is enlarged
  sound: true,         // MBR_SOUND
  volume: 1,           // master gain 0..1
  audioLatency: 25,    // ms behind the game's mix (40 on touch devices by default)
  gameSpeed: 60,       // Act Cadenza clamps 30..180 fps
  screenMode: 'windowed',
  mouse: false,
  lowLatency: false,   // MBR_LOW_LATENCY: a canvas shown without the page's compositing (may tear)
  language: 'en',      // the game's own text: 'en' or 'ja' (lib/language.js)
});

function isPhoneDefault() {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const noHover = window.matchMedia('(hover: none)').matches;
  const hasTouch = (navigator.maxTouchPoints || 0) > 0 || 'ontouchstart' in window;
  return coarse || (noHover && hasTouch);
}

/**
 * The game text a browser starts with: Japanese when the first language it asks pages for is
 * Japanese ('ja', 'ja-JP'), English otherwise. Only the first one counts: someone who reads
 * English first and Japanese second gets the English game.
 */
export function deviceLanguage(nav = globalThis.navigator) {
  let first = '';
  try { first = (nav && ((nav.languages && nav.languages[0]) || nav.language)) || ''; } catch { /* no navigator */ }
  return /^ja(-|$)/i.test(String(first)) ? 'ja' : 'en';
}

// What this device starts with, and what "Reset to defaults" goes back to.
export function defaultHostSettings() {
  const language = deviceLanguage();
  if (!isPhoneDefault()) return { ...HOST_DEFAULTS, language };
  // A phone's default scaling is 'sharp': two blits by the GPU instead of the upscale shader's
  // sixteen texture reads for every screen pixel, which a phone's GPU pays for in heat and battery.
  return { ...HOST_DEFAULTS, audioLatency: 40, scaling: 'sharp', language };
}

const SCALES = ['fit', '1', '2', '3', '4'];
export const GAME_LANGUAGES = ['en', 'ja'];
export const SCALINGS = ['sharp', 'pixels', 'smooth', 'upscale'];
const clamp = (v, lo, hi, def) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def);

export function normalizeHostSettings(s = {}, defaults = HOST_DEFAULTS) {
  const d = defaults;
  return {
    scale: SCALES.includes(String(s.scale)) ? String(s.scale) : d.scale,
    scaling: SCALINGS.includes(s.scaling) ? s.scaling : s.smooth === true ? 'smooth' : d.scaling,
    sound: typeof s.sound === 'boolean' ? s.sound : d.sound,
    volume: clamp(Number(s.volume), 0, 1, d.volume),
    audioLatency: Math.round(clamp(Number(s.audioLatency), 10, 500, d.audioLatency)),
    gameSpeed: Math.round(clamp(Number(s.gameSpeed), 30, 180, d.gameSpeed)),
    screenMode: s.screenMode === 'fullscreen' ? 'fullscreen' : 'windowed',
    mouse: typeof s.mouse === 'boolean' ? s.mouse : d.mouse,
    lowLatency: typeof s.lowLatency === 'boolean' ? s.lowLatency : d.lowLatency,
    language: GAME_LANGUAGES.includes(s.language) ? s.language : d.language,
  };
}

/**
 * The browser's localStorage, or null where the browser refuses it: with site data blocked the
 * `localStorage` getter itself throws, and as a default argument that throw is outside any try.
 */
export function browserStorage() {
  try { return globalThis.localStorage || null; } catch { return null; }
}

export function loadHostSettings(storage = browserStorage()) {
  const d = defaultHostSettings();
  try {
    const t = storage && storage.getItem(STORAGE_KEY);
    return normalizeHostSettings(t ? JSON.parse(t) : {}, d);
  } catch {
    return normalizeHostSettings({}, d);
  }
}

export function saveHostSettings(s, storage = globalThis.localStorage) {
  const n = normalizeHostSettings(s);
  storage.setItem(STORAGE_KEY, JSON.stringify(n));
  return n;
}

function storedRecord(storage) {
  try {
    const o = JSON.parse((storage && storage.getItem(STORAGE_KEY)) || 'null');
    return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
  } catch {
    return null;
  }
}

/**
 * The language this browser has saved, or null when it has saved none. loadHostSettings always
 * names one (the browser's own when nothing is saved), so it cannot tell a choice from a default.
 */
export function storedLanguage(storage = browserStorage()) {
  const o = storedRecord(storage);
  return o && GAME_LANGUAGES.includes(o.language) ? o.language : null;
}

/**
 * Save the language and nothing else (the phone pad's language buttons). What is stored of the
 * other settings stays as it is, and what is not stored stays unset, so it goes on following
 * this device's defaults: saveHostSettings would write every setting down at today's default.
 * Throws where the browser refuses storage, as saveHostSettings does.
 */
export function saveLanguage(language, storage = globalThis.localStorage) {
  if (!GAME_LANGUAGES.includes(language)) return null;
  storage.setItem(STORAGE_KEY, JSON.stringify({ ...(storedRecord(storage) || {}), language }));
  return language;
}

export const isUnattended = (params) => !!params.get('run') && params.get('player') !== '1';

export function pageSettings(params, stored = loadHostSettings()) {
  const unattended = isUnattended(params);
  // what `stored` leaves out is this device's default, as in loadHostSettings
  const s = unattended ? { ...HOST_DEFAULTS } : normalizeHostSettings(stored, defaultHostSettings());
  const env = {};
  if (!unattended && !params.get('sound') && !s.sound) env.MBR_SOUND = '0';
  if (!unattended && s.gameSpeed !== HOST_DEFAULTS.gameSpeed) env.MBR_GAME_SPEED = String(s.gameSpeed);
  const scaling = SCALINGS.includes(params.get('scaling')) ? params.get('scaling')
    : params.has('smooth') ? (params.get('smooth') === '1' ? 'smooth' : 'pixels')
    : unattended ? 'pixels' : s.scaling;
  if (scaling === 'sharp') env.MBR_SMOOTH = '2';
  if (scaling === 'upscale') env.MBR_SMOOTH = '3';
  // ?lowlatency=1|0 wins over the stored choice
  const low = params.has('lowlatency') ? params.get('lowlatency') === '1' : !unattended && s.lowLatency;
  if (low) env.MBR_LOW_LATENCY = '1';
  return {
    scale: params.get('scale') || s.scale,
    scaling,
    volume: s.volume,
    audioLatency: Number(params.get('audioLatency')) || s.audioLatency,
    fullscreen: s.screenMode === 'fullscreen',
    mouse: params.has('mouse') ? params.get('mouse') === '1' : !unattended && s.mouse,
    // ?lang=en|ja wins over the stored choice, and that over the browser's language
    // (defaultHostSettings); an unattended run is in English unless it asks
    language: GAME_LANGUAGES.includes(params.get('lang')) ? params.get('lang') : s.language,
    env,
  };
}

/** The ?lang= of a page address, when it names a language; else null. */
export function addressLanguage(search) {
  const v = new URLSearchParams(search).get('lang');
  return GAME_LANGUAGES.includes(v) ? v : null;
}

/**
 * A page address without its ?lang=, or null when it has none. For the restart after the
 * Settings page saved: a ?lang= left in the address (a shared link) would win over the language
 * just saved, and the game would come back in the old one.
 */
export function addressWithoutLanguage(href) {
  const u = new URL(href);
  if (!u.searchParams.has('lang')) return null;
  u.searchParams.delete('lang');
  return u.href;
}

export function holdGameLock() {
  if (!globalThis.navigator || !navigator.locks) return;
  navigator.locks.request(GAME_LOCK, { mode: 'shared' }, () => new Promise(() => {})).catch(() => {});
}

export async function gameIsRunning() {
  if (!globalThis.navigator || !navigator.locks || !navigator.locks.query) return null;
  const q = await navigator.locks.query();
  return [...(q.held || []), ...(q.pending || [])].some((l) => l.name === GAME_LOCK);
}

// ------------------------------------------------------------ settings & saves zip

export function settingsZipFiles(files, host) {
  const out = [];
  for (const [rel, data] of Object.entries(files)) {
    if (data) out.push({ path: `MBAC/${rel}`, data });
  }
  out.push({ path: ZIP_SETTINGS_NAME, data: new TextEncoder().encode(JSON.stringify(normalizeHostSettings(host), null, 2) + '\n') });
  return out;
}

export async function parseSettingsZip(bytes) {
  const entries = await readZip(bytes, { maxTotal: 16 << 20 });
  const files = {};
  let host = null;
  for (const e of entries) {
    if (e.isDir) continue;
    const norm = e.path.replace(/\\/g, '/');
    const lower = norm.toLowerCase();
    if (lower === 'mbac/app.cfg') {
      if (e.data.length !== APP_CFG_SIZE) throw new ZipError(`MBAC/app.cfg is ${e.data.length} bytes, not ${APP_CFG_SIZE}`);
      parseAppCfg(e.data);
      files['app.cfg'] = e.data;
    } else if (lower === 'mbac/cfg.cfg') {
      if (e.data.length !== CFG_SIZE) throw new ZipError(`MBAC/cfg.cfg is ${e.data.length} bytes, not ${CFG_SIZE}`);
      files['cfg.cfg'] = e.data;
    } else if (lower === 'mbac/_ranking.dat') {
      files['_Ranking.dat'] = e.data;
    } else if (lower.startsWith('mbac/replay/')) {
      files[norm.slice(5)] = e.data;
    } else if (lower === ZIP_SETTINGS_NAME) {
      // a backup from before the language setting has none: this browser's own, as with no backup
      try { host = normalizeHostSettings(JSON.parse(new TextDecoder().decode(e.data)), { ...HOST_DEFAULTS, language: deviceLanguage() }); }
      catch { throw new ZipError(`${ZIP_SETTINGS_NAME} is not valid JSON`); }
    }
  }
  if (!Object.keys(files).length && !host) {
    throw new ZipError(`the zip holds no Act Cadenza settings or saves (MBAC/app.cfg, MBAC/cfg.cfg, MBAC/_Ranking.dat, MBAC/Replay/*, or ${ZIP_SETTINGS_NAME})`);
  }
  return { files, host };
}
