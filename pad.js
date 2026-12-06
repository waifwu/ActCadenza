// Standalone Phone Controller page (pad.html) for MELTY BLOOD Act Cadenza Ver.B.
// Pairs with a desktop game tab via QR code (#room=CODE&p=1|2) and streams 10-bit controller
// state directly over local Wi-Fi (WebRTC UDP on Cloudflare, or LAN WebSocket on serve.mjs).

import { attachTouchControls } from './lib/touch-controls.js';
import { createPadClient, cleanRoomCode, PAD_BIT } from './lib/remote-pad.js';
import { saveLanguage } from './lib/settings-store.js';
import { applyI18n, getUiLanguage, resolveUiLanguage, t } from './lib/i18n.js';

const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
applyI18n(document, resolveUiLanguage());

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

// The viewport line asks for no zooming, but Safari lets people zoom every page, and the
// touch-action rules alone have not kept it out. So: a touch on the parts of the controller
// that work by pointer events is claimed outright (they need no click, and a claimed touch
// cannot start a double-tap or a pinch), two fingers moving are refused, and so is Safari's
// own pinch event. If the page is zoomed in anyway, all of that steps aside (and the page says
// so) until it is back to normal size: what keeps a pinch out would also keep the way back out.
function setupZoomGuard(releaseAll) {
  const vv = window.visualViewport;
  const note = $('pad-zoom-note');
  const root = document.documentElement;
  let zoomed = false;
  const sync = () => {
    const now = !!vv && vv.scale > 1.03;
    // the note stays in view, at reading size, whatever the zoom
    if (now) note.style.transform = `translate(${vv.offsetLeft}px, ${vv.offsetTop}px) scale(${1 / vv.scale})`;
    else note.style.transform = '';
    if (now === zoomed) return;
    zoomed = now;
    root.classList.toggle('pad-zoomed', zoomed);
    note.hidden = !zoomed;
    if (zoomed) releaseAll();
  };
  if (vv) {
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
  }
  window.addEventListener('pageshow', sync);

  const ownTouch = (t) => {
    const el = t instanceof Element ? t : t && t.parentElement;
    return !!el && !!el.closest('.tc-zone, .sp-btn, .sp-face-btn, .sp-str, #pad-pause');
  };
  const opts = { capture: true, passive: false };
  document.addEventListener('touchstart', (e) => {
    if (!zoomed && e.cancelable && ownTouch(e.target)) e.preventDefault();
  }, opts);
  document.addEventListener('touchmove', (e) => {
    if (!zoomed && e.cancelable && e.touches.length > 1) e.preventDefault();
  }, opts);
  for (const type of ['gesturestart', 'gesturechange']) {
    document.addEventListener(type, (e) => { if (!zoomed && e.cancelable) e.preventDefault(); }, opts);
  }
  sync();
}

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

const init = parseHash();
const slotBtn = $('pad-slot');
const pill = $('pad-pill');
const statusEl = $('pad-status');
const statusFull = statusEl.querySelector('.pad-status-full');
const statusCompact = statusEl.querySelector('.pad-status-compact');
const banner = $('pad-banner');
const bannerText = $('pad-banner-text');
const fsBtn = $('pad-fs');
const rootEl = document.documentElement;
const dlg = $('pad-settings');

// ---- Auto-fullscreen when rotated to landscape while connected as a controller
const canFs = !!(rootEl.requestFullscreen || rootEl.webkitRequestFullscreen) && document.fullscreenEnabled !== false;
const isFs = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
const isLandscape = () => {
  if (window.matchMedia) return window.matchMedia('(orientation: landscape)').matches;
  return window.innerWidth > window.innerHeight;
};

let connectedNow = false;
let pendingAutoFs = false;
let userExitedFs = false;
let autoEnteredFs = false;
let enteringAutoFs = false;
let fsInFlight = false;
let touch = null;
let specials = null;

const syncFsBtn = () => {
  if (!canFs) return;
  fsBtn.hidden = false;
  fsBtn.textContent = isFs() ? t('pad.exit') : t('pad.full');
};

async function enterFullscreen(auto = false) {
  if (!canFs || isFs() || fsInFlight) return false;
  fsInFlight = true;
  enteringAutoFs = auto;
  try {
    if (rootEl.requestFullscreen) await rootEl.requestFullscreen({ navigationUI: 'hide' });
    else if (rootEl.webkitRequestFullscreen) rootEl.webkitRequestFullscreen();
    if (isFs()) {
      autoEnteredFs = auto;
      enteringAutoFs = false;
      pendingAutoFs = false;
      return true;
    }
    return false;
  } catch {
    // Most mobile browsers require fresh user activation for requestFullscreen: keep armed so
    // the very next touch on the controller completes fullscreen seamlessly.
    enteringAutoFs = false;
    if (auto) pendingAutoFs = true;
    return false;
  } finally {
    fsInFlight = false;
    syncFsBtn();
  }
}

async function exitFullscreen() {
  if (!canFs || !isFs() || fsInFlight) return;
  fsInFlight = true;
  try {
    if (document.exitFullscreen) await document.exitFullscreen();
    else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
  } catch { /* ignore */ }
  finally {
    fsInFlight = false;
    syncFsBtn();
  }
}

const maybeAutoFullscreen = () => {
  if (!canFs || !connectedNow || !isLandscape() || userExitedFs || isFs() || dlg.open) return;
  pendingAutoFs = true;
  enterFullscreen(true);
};

let lastLandscape = isLandscape();
const onOrientationChange = () => {
  const land = isLandscape();
  if (land === lastLandscape) return;
  lastLandscape = land;
  if (land) {
    maybeAutoFullscreen();
  } else {
    // Rotating back to portrait resets manual exit preference and exits auto-entered fullscreen.
    userExitedFs = false;
    pendingAutoFs = false;
    if (autoEnteredFs && isFs()) {
      autoEnteredFs = false;
      exitFullscreen();
    }
  }
};

if (canFs) {
  syncFsBtn();
  fsBtn.addEventListener('click', async () => {
    if (isFs()) {
      userExitedFs = isLandscape();
      autoEnteredFs = false;
      pendingAutoFs = false;
      await exitFullscreen();
    } else {
      userExitedFs = false;
      await enterFullscreen(false);
    }
  });
  const onFsChange = () => {
    const on = isFs();
    if (!on) {
      if (isLandscape() && autoEnteredFs) userExitedFs = true;
      autoEnteredFs = false;
      enteringAutoFs = false;
    } else {
      autoEnteredFs = enteringAutoFs;
      enteringAutoFs = false;
      pendingAutoFs = false;
    }
    syncFsBtn();
  };
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);

  if (screen.orientation && typeof screen.orientation.addEventListener === 'function') {
    screen.orientation.addEventListener('change', onOrientationChange);
  }
  window.addEventListener('orientationchange', onOrientationChange);
  window.addEventListener('resize', onOrientationChange);
  if (window.matchMedia) {
    const mq = window.matchMedia('(orientation: landscape)');
    if (mq.addEventListener) mq.addEventListener('change', onOrientationChange);
  }
  const onGestureForFs = (e) => {
    if (!pendingAutoFs || !connectedNow || !isLandscape() || userExitedFs || isFs() || dlg.open) return;
    if (e.target && e.target.closest && e.target.closest('#pad-fs, #pad-opts-btn')) return;
    enterFullscreen(true);
  };
  window.addEventListener('pointerdown', onGestureForFs, { capture: true, passive: true });
  window.addEventListener('touchend', onGestureForFs, { capture: true, passive: true });
}

// ---- Connection state UI
// With no game page in the room the pad waits without sending anything. A reload of the game
// page is over in a few seconds, so the hint only comes when the wait is longer than that.
const WAIT_HINT_MS = 6000;
let waitHint = 0;
let lastState = null;

const ERROR_CODE_KEYS = {
  no_direct: 'pad.errNoDirect',
  no_rtc: 'pad.errNoRtc',
  old_code: 'pad.errOldCode',
  lost: 'pad.errLost',
  missing_code: 'pad.errMissingCode',
  no_server: 'pad.errNoServer',
};

const padErrorText = ({ state, player, error, errorCode }) => {
  if (errorCode && ERROR_CODE_KEYS[errorCode]) return t(ERROR_CODE_KEYS[errorCode]);
  if (state === 'kicked') return t('pad.errKicked');
  if (state === 'replaced') return t('pad.errReplaced', { p: player });
  if (state === 'nodirect') return t('pad.errNoDirect');
  return error || t('pad.errGeneric');
};

const renderState = (st) => {
  lastState = st;
  const { player, state, rttMs } = st;
  document.body.dataset.player = String(player);
  slotBtn.textContent = `P${player}`;
  for (const b of document.querySelectorAll('[data-pad-player]')) {
    b.setAttribute('aria-pressed', String(Number(b.dataset.padPlayer) === player));
  }
  pill.dataset.state = state;
  const ms = Number.isFinite(rttMs) ? ` · ${rttMs} ms` : '';
  const fullLabels = {
    connecting: t('pad.connecting'),
    p2p: `Wi-Fi P2P${ms}`,
    lan: `Wi-Fi LAN${ms}`,
    waiting: t('pad.waitingFull'),
    disconnected: t('pad.reconnecting'),
    nodirect: t('pad.noDirectFull'),
    kicked: t('pad.disconnected'),
    replaced: t('pad.taken', { p: player }),
    error: t('pad.offline'),
  };
  const compactLabels = {
    connecting: t('pad.connecting'),
    p2p: `P2P${ms}`,
    lan: `LAN${ms}`,
    waiting: t('pad.waitingCompact'),
    disconnected: t('pad.reconnecting'),
    nodirect: t('pad.noDirectCompact'),
    kicked: t('pad.offline'),
    replaced: t('pad.taken', { p: player }),
    error: t('pad.offline'),
  };
  statusFull.textContent = fullLabels[state] || state;
  statusCompact.textContent = compactLabels[state] || fullLabels[state] || state;

  const wasConnected = connectedNow;
  connectedNow = state === 'p2p' || state === 'lan';
  if (connectedNow && !wasConnected) maybeAutoFullscreen();
  if (!connectedNow) {
    pendingAutoFs = false;
    if (wasConnected || state === 'kicked' || state === 'replaced' || state === 'nodirect' || state === 'error') {
      if (touch) touch.releaseAll();
      if (specials) specials.releaseAll();
    }
  }

  if (state !== 'waiting') { clearTimeout(waitHint); waitHint = 0; }
  if (state === 'error' || state === 'kicked' || state === 'replaced' || state === 'nodirect') {
    bannerText.textContent = padErrorText(st);
    banner.hidden = false;
  } else if (state === 'waiting') {
    if (!banner.hidden) bannerText.textContent = t('pad.errWaitingRoom');
    else if (!waitHint) {
      waitHint = setTimeout(() => {
        waitHint = 0;
        if (pill.dataset.state !== 'waiting') return;
        bannerText.textContent = t('pad.errWaitingRoom');
        banner.hidden = false;
      }, WAIT_HINT_MS);
    }
  } else {
    banner.hidden = true;
  }
};

const client = createPadClient({
  room: init.room,
  player: init.player,
  onState: renderState,
});

// ---- Input combiner: live D-pad/face buttons + instant chord buttons + timed special motion macros
let touchMask = 0;
let chordMask = 0;
let macroMask = 0;
let macroActive = false;

const syncMask = () => {
  client.setMask(macroActive ? macroMask : (touchMask | chordMask));
};

touch = attachTouchControls({
  onState: (mask) => {
    touchMask = mask;
    syncMask();
  },
});

// Keep phone pad always visible in standalone controller mode even if a Bluetooth pad is paired.
if (touch.getPrefs().visibility === 'off') touch.setPrefs({ visibility: 'on' });

// ---- Special Attack & Action Deck (Act Cadenza Ver.B authentic specials, Arc Drive, Throw, Evade, Bunker)
const SPECIALS_KEY = 'mbac.pad.specials.v1';
const loadSpecialsPref = () => {
  try { return localStorage.getItem(SPECIALS_KEY) !== 'off'; } catch { return true; }
};
const saveSpecialsPref = (on) => {
  try { localStorage.setItem(SPECIALS_KEY, on ? 'on' : 'off'); } catch { /* ignore */ }
};

function mountSpecialDeck() {
  const root = touch.root;
  const rightZone = root.querySelector('.tc-right');
  const deck = document.createElement('section');
  deck.id = 'pad-specials';
  deck.className = 'pad-specials';
  deck.dataset.i18nAria = 'pad.specialsAria';
  deck.setAttribute('aria-label', t('pad.specialsAria'));

  let facingRight = init.player !== 2; // P1 starts facing right, P2 starts facing left
  let strength = 'B'; // 'A' | 'B' | 'C' (EX); B works at 0% Magic Circuit
  let showDeck = loadSpecialsPref();
  let macroRunId = 0;
  let macroTimers = [];
  let activeMacroBtn = null;
  const activeChords = new Map(); // pointerId -> { mask, el }

  const pulse = (ms = 9) => {
    if (!touch.canVibrate || !touch.getPrefs().haptics) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    try { navigator.vibrate(ms); } catch { /* ignore */ }
  };

  const stopMacro = () => {
    macroRunId++;
    for (const id of macroTimers) clearTimeout(id);
    macroTimers = [];
    if (activeMacroBtn) { activeMacroBtn.classList.remove('active'); activeMacroBtn = null; }
    if (macroActive) {
      macroActive = false;
      macroMask = 0;
      syncMask();
    }
  };

  const recomputeChords = () => {
    let m = 0;
    const heldEls = new Set();
    for (const entry of activeChords.values()) {
      m |= entry.mask;
      heldEls.add(entry.el);
    }
    chordMask = m;
    for (const b of chordBtns) b.classList.toggle('active', heldEls.has(b));
    syncMask();
  };

  const releaseAllSpecials = () => {
    stopMacro();
    if (activeChords.size) {
      activeChords.clear();
      recomputeChords();
    }
  };

  // Each motion step holds 34 ms (~2 frames at 60 fps, >28 ms UDP duplicate resend window)
  // so every step reliably lands on Cloudflare WebRTC UDP and inside MBAC's input buffer.
  const STEP_MS = 34;
  const HIT_MS = 76;
  const dirBits = () => ({
    F: facingRight ? PAD_BIT.RIGHT : PAD_BIT.LEFT,
    B: facingRight ? PAD_BIT.LEFT : PAD_BIT.RIGHT,
    D: PAD_BIT.DOWN,
  });

  const buildMotionSteps = (kind, btnKey) => {
    const { F, B, D } = dirBits();
    const K = PAD_BIT[btnKey];
    if (kind === 'qcf') return [[D, STEP_MS], [D | F, STEP_MS], [F, STEP_MS], [F | K, HIT_MS]];
    if (kind === 'qcb') return [[D, STEP_MS], [D | B, STEP_MS], [B, STEP_MS], [B | K, HIT_MS]];
    if (kind === 'dp') return [[F, STEP_MS], [D, STEP_MS], [D | F, STEP_MS], [D | F | K, HIT_MS]];
    if (kind === 'dd') return [[D, 38], [0, 38], [D | K, HIT_MS]];
    if (kind === 'bunker') return [[D, STEP_MS], [D | B, STEP_MS], [B, STEP_MS], [B | PAD_BIT.D, HIT_MS]];
    if (kind === 'arcdrive') return [[B, STEP_MS], [D | B, STEP_MS], [D, STEP_MS], [D | F, STEP_MS], [F, STEP_MS], [F | PAD_BIT.C, 84]];
    return [];
  };

  const runMotion = (btn, kind, fixedBtn = null) => {
    stopMacro();
    const steps = buildMotionSteps(kind, fixedBtn || strength);
    if (!steps.length) return;
    const run = ++macroRunId;
    activeMacroBtn = btn;
    btn.classList.add('active');
    pulse(kind === 'arcdrive' ? 14 : 9);
    macroActive = true;
    let at = 0;
    for (const [m, dur] of steps) {
      const fire = () => {
        if (run !== macroRunId) return;
        macroMask = m;
        syncMask();
      };
      if (at === 0) fire();
      else macroTimers.push(setTimeout(fire, at));
      at += dur;
    }
    macroTimers.push(setTimeout(() => {
      if (run !== macroRunId) return;
      stopMacro();
    }, at));
  };

  // Top control row: Facing toggle + Strength (A / B / EX)
  const bar = document.createElement('div');
  bar.className = 'sp-bar';

  const faceBtn = document.createElement('button');
  faceBtn.type = 'button';
  faceBtn.className = 'sp-face-btn';
  faceBtn.id = 'sp-facing';
  faceBtn.dataset.i18nAria = 'pad.facingAria';
  faceBtn.setAttribute('aria-label', t('pad.facingAria'));

  const strGroup = document.createElement('div');
  strGroup.className = 'sp-str';
  strGroup.setAttribute('role', 'group');
  strGroup.dataset.i18nAria = 'pad.strengthAria';
  strGroup.setAttribute('aria-label', t('pad.strengthAria'));
  const strBtns = [];
  for (const [k, text] of [['A', 'A'], ['B', 'B'], ['C', 'EX']]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.str = k;
    b.textContent = text;
    b.setAttribute('aria-pressed', String(k === strength));
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      strength = k;
      pulse(6);
      renderDeck();
    });
    strGroup.append(b);
    strBtns.push(b);
  }
  bar.append(faceBtn, strGroup);

  // 8 authentic Act Cadenza Ver.B special & system buttons
  const grid = document.createElement('div');
  grid.className = 'sp-grid';

  // Arrow angles when facing right (0=R, 45=DR, 90=D, 135=DL, 180=L). Mirroring horizontally maps deg -> 180 - deg.
  const arrowSeq = (degs) => degs.map((d) => (facingRight ? d : (180 - d + 360) % 360));
  const specs = [
    { id: 'qcf', nameKey: 'pad.spQcf', kind: 'motion', degs: [90, 45, 0], usesStr: true, cls: '' },
    { id: 'qcb', nameKey: 'pad.spQcb', kind: 'motion', degs: [90, 135, 180], usesStr: true, cls: '' },
    { id: 'dp', nameKey: 'pad.spDp', kind: 'motion', degs: [0, 90, 45], usesStr: true, cls: '' },
    { id: 'dd', nameKey: 'pad.spDd', kind: 'motion', degs: [90, 90], usesStr: true, cls: '' },
    { id: 'throw', nameKey: 'pad.spThrow', kind: 'chord', mask: PAD_BIT.A | PAD_BIT.D, keys: ['A', 'D'], cls: 'sp-chord' },
    { id: 'evade', nameKey: 'pad.spEvade', kind: 'chord', mask: PAD_BIT.DOWN | PAD_BIT.A | PAD_BIT.B, degs: [90], keys: ['A', 'B'], cls: 'sp-chord' },
    { id: 'bunker', nameKey: 'pad.spBunker', kind: 'motion', degs: [90, 135, 180], fixedKey: 'D', cls: 'sp-def' },
    { id: 'arcdrive', nameKey: 'pad.spArcDrive', kind: 'motion', degs: [180, 135, 90, 45, 0], fixedKey: 'C', cls: 'sp-super' },
  ];

  const btnEntries = [];
  const chordBtns = [];
  for (const s of specs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `sp-btn ${s.cls}`.trim();
    btn.dataset.special = s.id;
    const nameEl = document.createElement('span');
    nameEl.className = 'sp-name';
    nameEl.textContent = t(s.nameKey);
    const seqEl = document.createElement('span');
    seqEl.className = 'sp-seq';
    seqEl.setAttribute('aria-hidden', 'true');
    btn.append(nameEl, seqEl);

    if (s.kind === 'motion') {
      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        runMotion(btn, s.id, s.fixedKey || null);
      });
    } else {
      chordBtns.push(btn);
      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        activeChords.set(e.pointerId, { mask: s.mask, el: btn });
        pulse(8);
        recomputeChords();
      });
      const endChord = (e) => {
        if (!activeChords.has(e.pointerId)) return;
        activeChords.delete(e.pointerId);
        recomputeChords();
      };
      btn.addEventListener('pointerup', endChord);
      btn.addEventListener('pointercancel', endChord);
      btn.addEventListener('lostpointercapture', endChord);
    }
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    grid.append(btn);
    btnEntries.push({ spec: s, btn, nameEl, seqEl });
  }

  deck.append(bar, grid);
  if (rightZone) root.insertBefore(deck, rightZone);
  else root.append(deck);

  const renderDeck = () => {
    deck.hidden = !showDeck;
    for (const b of dlg.querySelectorAll('[data-pad-specials]')) {
      b.setAttribute('aria-pressed', String((b.dataset.padSpecials === 'on') === showDeck));
    }
    faceBtn.replaceChildren();
    const facingWord = t('pad.facing');
    if (facingRight) {
      faceBtn.append(`${facingWord} `, makeArrow(0));
    } else {
      faceBtn.append(makeArrow(180), ` ${facingWord}`);
    }
    for (const b of strBtns) b.setAttribute('aria-pressed', String(b.dataset.str === strength));

    for (const { spec, btn, nameEl, seqEl } of btnEntries) {
      const spName = t(spec.nameKey);
      nameEl.textContent = spName;
      seqEl.replaceChildren();
      if (spec.degs) {
        for (const deg of arrowSeq(spec.degs)) seqEl.append(makeArrow(deg));
      }
      if (spec.usesStr) {
        const k = document.createElement('span');
        k.className = 'sp-key';
        const label = strength === 'C' ? 'EX' : strength;
        k.dataset.k = label;
        k.textContent = label;
        seqEl.append(k);
        btn.setAttribute('aria-label', `${spName} (${label})`);
      } else if (spec.fixedKey) {
        const k = document.createElement('span');
        k.className = 'sp-key';
        k.dataset.k = spec.fixedKey;
        k.textContent = spec.fixedKey;
        seqEl.append(k);
        btn.setAttribute('aria-label', `${spName} (${spec.fixedKey})`);
      } else if (spec.keys) {
        spec.keys.forEach((ch, idx) => {
          if (idx) seqEl.append('+');
          const k = document.createElement('span');
          k.className = 'sp-key';
          k.dataset.k = ch;
          k.textContent = ch;
          seqEl.append(k);
        });
        btn.setAttribute('aria-label', `${spName} (${spec.keys.join('+')})`);
      }
    }
  };

  faceBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    facingRight = !facingRight;
    pulse(6);
    renderDeck();
  });

  for (const b of dlg.querySelectorAll('[data-pad-specials]')) {
    b.addEventListener('click', () => {
      showDeck = b.dataset.padSpecials === 'on';
      saveSpecialsPref(showDeck);
      if (!showDeck) releaseAllSpecials();
      renderDeck();
    });
  }

  window.addEventListener('blur', releaseAllSpecials);
  window.addEventListener('pagehide', releaseAllSpecials);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') releaseAllSpecials(); });

  renderDeck();
  return {
    releaseAll: releaseAllSpecials,
    setDefaultFacing(player) { facingRight = player !== 2; renderDeck(); },
    setVisible(on) { showDeck = !!on; saveSpecialsPref(showDeck); if (!showDeck) releaseAllSpecials(); renderDeck(); },
    refreshLabels: renderDeck,
    get facing() { return facingRight ? 'right' : 'left'; },
    get strength() { return strength; },
  };
}

specials = mountSpecialDeck();

$('pad-pause').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  client.pulsePause();
});

$('pad-retry').addEventListener('click', () => client.reconnect());

const switchPlayer = (p) => {
  touch.releaseAll();
  specials.releaseAll();
  specials.setDefaultFacing(p);
  client.switchPlayer(p);
  const hash = `#room=${encodeURIComponent(client.room)}&p=${p}&lang=${getUiLanguage()}`;
  try { history.replaceState(null, '', hash); } catch { location.hash = hash; }
};
slotBtn.addEventListener('click', () => switchPlayer(client.player === 1 ? 2 : 1));
for (const b of document.querySelectorAll('[data-pad-player]')) {
  b.addEventListener('click', () => switchPlayer(Number(b.dataset.padPlayer)));
}

// Controller options dialog (follows native <dialog> + closedby="any" + Safari fallback)
$('pad-opts-btn').addEventListener('click', () => {
  touch.releaseAll();
  specials.releaseAll();
  dlg.showModal();
});
$('ps-close').addEventListener('click', () => dlg.close());
dlg.addEventListener('close', () => { dlg.returnValue = ''; maybeAutoFullscreen(); });
if (!('closedBy' in HTMLDialogElement.prototype)) {
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOut = false;
  dlg.addEventListener('pointerdown', (e) => { pressedOut = outside(e); });
  dlg.addEventListener('pointerup', (e) => { if (pressedOut && outside(e)) dlg.close(); });
}

const langBtns = [...dlg.querySelectorAll('[data-pad-lang]')];
const syncPadLang = (lang) => {
  applyI18n(document, lang);
  for (const b of langBtns) b.setAttribute('aria-pressed', String(b.dataset.padLang === lang));
  syncFsBtn();
  if (specials) specials.refreshLabels();
  if (lastState) renderState(lastState);
};
for (const b of langBtns) {
  b.addEventListener('click', () => {
    const lang = b.dataset.padLang;
    try { saveLanguage(lang); } catch { /* private mode */ }
    const hash = `#room=${encodeURIComponent(client.room)}&p=${client.player}&lang=${lang}`;
    try { history.replaceState(null, '', hash); } catch { /* ignore */ }
    syncPadLang(lang);
  });
}
syncPadLang(getUiLanguage());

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
setupZoomGuard(() => { touch.releaseAll(); specials.releaseAll(); });
window.mbPad = { client, touch, specials };
