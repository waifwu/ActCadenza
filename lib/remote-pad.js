// 2-Player QR Phone Controller transport + key-injection bridge for Act Cadenza Ver.B.
//
// Works over both:
//   - Cloudflare Workers: the room (a Durable Object) only introduces the phone and the game
//     page to each other. Input goes over a direct WebRTC data channel (UDP), and the phone
//     leaves the room as soon as that channel is open. There is no relay: a phone that cannot
//     connect directly stops and says so. Nothing but the introduction passes through the room,
//     so it sleeps for the whole of a game.
//   - Local LAN serve.mjs: a built-in WebSocket relay straight over local Wi-Fi (~1-3 ms).
//
// Zero WASM rebuild: reserves 19 unused DIK scancodes (9 for P1, 9 for P2, 1 shared PAUSE)
// via remoteRuntimeText() appended to host.controlsText when phone pads are active.
//
// The room (worker/index.js on Cloudflare, attachLanPadRelay in serve.mjs: the same rules in both)
//   WS /api/pad/room/CODE?v=2&role=host&key=KEY
//   WS /api/pad/room/CODE?v=2&role=pad&player=1|2&id=PADID&auto=0|1
//     KEY   the game page's own secret; CODE is derived from it (roomCodeForKey), so only the
//           page that made the room can be its host. Only this site's pages are let in (Origin).
//     id    the pad page's own random id, so phones can be told apart
//     auto  1 when the pad is coming back by itself after a lost connection; such a pad never
//           takes a player from another phone (two phones on one code would otherwise throw
//           each other out for ever), a new scan / Retry / player switch (auto=0) does
//   room -> pad    { t: 'host', on }   on joining and whenever the game page comes or goes; with
//                                      no game page the pad sends nothing, so the room can sleep
//                  { t: 'replaced' }   another phone (or tab, for a host) took this place: stop
//   room -> host   { t: 'join', p, id, auto } / { t: 'leave', p }
//   pad  -> host   stamped with p: offer, ice (and on the LAN: in, ping, rtt)
//   host -> pad    with `to`: answer, ice, kick, replaced (and on the LAN: pong)
// A pad on the direct connection has left the room, so the game page sends it away over the
// data channel (packet 5) and remembers its id in case the packets were lost.
// Neither end asks the server for ever: both come back by themselves a few times, a little
// later each time, and then stop until a person asks (AUTO_MAX, HOST_RETRY_MAX).

import {
  current as currentControls, DIK, RESERVED, GAME_KEYS, PAGE_DEFAULT_KEYS, GAME_OTHER_KEYS, PAGE_PAUSE, runtimeAction,
} from './controls-model.js';

export const PAD_BITS = Object.freeze([
  'UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'B', 'C', 'D', 'Q', 'PAUSE',
]);

export const PAD_BIT = Object.freeze(Object.fromEntries(PAD_BITS.map((name, i) => [name, 1 << i])));

// Actions for both remote players (P1 + PAUSE match touchKeys order; P2 follows).
const REMOTE_ACTIONS = Object.freeze([
  'P1.UP', 'P1.DOWN', 'P1.LEFT', 'P1.RIGHT', 'P1.A', 'P1.B', 'P1.C', 'P1.D', 'P1.Q', 'PAUSE',
  'P2.UP', 'P2.DOWN', 'P2.LEFT', 'P2.RIGHT', 'P2.A', 'P2.B', 'P2.C', 'P2.D', 'P2.Q',
]);

const REMOTE_KEY_ORDER = [
  'PageUp', 'PageDown', 'Home', 'End', 'Insert', 'Delete',
  'Numpad7', 'Numpad8', 'Numpad9', 'Numpad4', 'Numpad5', 'Numpad6',
  'Numpad1', 'Numpad2', 'Numpad3', 'Numpad0',
  'F6', 'F7', 'F8', 'F9', 'F10', 'F1', 'F2', 'F3', 'F4',
  'Digit9', 'Digit8', 'Digit7', 'Digit6', 'Digit5', 'Digit4', 'Digit3', 'Digit0',
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Semicolon', 'Quote', 'Backquote', 'Backslash', 'Slash',
];

const REMOTE_KEY_NEVER = new Set([
  ...RESERVED, ...Object.keys(GAME_OTHER_KEYS), PAGE_PAUSE, GAME_KEYS.PAUSE,
  ...Object.values(GAME_KEYS[1]), ...Object.values(GAME_KEYS[2]), ...Object.values(PAGE_DEFAULT_KEYS),
  'Enter', 'NumpadEnter', 'Backspace', 'Space', 'Tab', 'AltLeft', 'AltRight',
]);

/** Dedicated KeyboardEvent.code for each remote P1/P2/PAUSE action, never colliding with user binds. */
export function remoteKeys(c) {
  const taken = new Set(REMOTE_KEY_NEVER);
  for (const ks of Object.values((c && c.keys) || {})) if (Array.isArray(ks)) for (const k of ks) taken.add(k);
  const free = [...new Set([...REMOTE_KEY_ORDER, ...Object.keys(DIK)])].filter((k) => DIK[k] !== undefined && !taken.has(k));
  const out = {};
  REMOTE_ACTIONS.forEach((action, i) => { if (free[i]) out[action] = free[i]; });
  return out;
}

/** Appended to host.controlsText (hle_input.c) so both remote phones work alongside keyboard bindings. */
export function remoteRuntimeText(c) {
  const hex = (code) => `0x${DIK[code].toString(16).padStart(2, '0')}`;
  const userKeys = new Set(Object.values((c && c.keys) || {}).flatMap((ks) => (Array.isArray(ks) ? ks : [])));
  const lines = ['# remote phone pads (P1 & P2, lib/remote-pad.js)'];
  for (const [action, code] of Object.entries(remoteKeys(c))) {
    const rt = runtimeAction(action);
    if (action !== 'PAUSE' && !Object.prototype.hasOwnProperty.call((c && c.keys) || {}, action)
      && !Object.prototype.hasOwnProperty.call(PAGE_DEFAULT_KEYS, action)) {
      const [p, a] = action.split('.');
      const own = GAME_KEYS[p.slice(1)][a];
      if (own && !userKeys.has(own)) lines.push(`key ${rt} ${hex(own)}   # ${action} -> ${own}: keep game key`);
    }
    lines.push(`key ${rt} ${hex(code)}   # ${action} -> ${code}: phone pad`);
  }
  return lines.join('\n') + '\n';
}

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // avoids 0/O, 1/I confusion
export function randomRoomCode(len = 6) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

export function cleanRoomCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

const ROOM_CODE_RE = /^[2-9A-HJ-NP-Z]{12}$/;
const HOST_KEY_RE = /^[2-9A-HJ-NP-Z]{20}$/;

// SHA-256, written out because crypto.subtle does not exist on a page opened at a plain-http
// LAN address (not a secure context), and the game page may be opened that way.
const SHA_K = (() => {
  const k = [];
  for (let n = 2; k.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (prime) k.push(n);
  }
  const frac = (x) => ((x - Math.floor(x)) * 4294967296) >>> 0;
  return { h: k.slice(0, 8).map((n) => frac(Math.sqrt(n))), k: k.map((n) => frac(Math.cbrt(n))) };
})();
function sha256(bytes) {
  const len = bytes.length;
  const buf = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  buf.set(bytes);
  buf[len] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(buf.length - 4, len * 8, false);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  const H = SHA_K.h.slice();
  const w = new Uint32Array(64);
  for (let off = 0; off < buf.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = (w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K.k[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, H[i], false);
  return out;
}

/**
 * The room code that belongs to a host key. The game page makes a random key and keeps it to
 * itself; the code in the QR codes is derived from it, and the room lets in as host only a
 * socket that shows the key (worker/index.js and serve.mjs work the code out the same way).
 * Whoever has only the code (a phone, or someone who saw the screen) cannot take the game
 * page's place.
 */
export function roomCodeForKey(key) {
  const d = sha256(new TextEncoder().encode(`mbac-pad:${key}`));
  let out = '';
  for (let i = 0; i < 12; i++) out += CODE_ALPHABET[d[i] & 31];
  return out;
}

// Binary wire packet (5 bytes on the UDP DataChannel):
//   [0] type: 1 = input state (seq u16 LE + mask u16 LE), 2 = ping (ts u32 LE), 3 = pong (ts u32 LE),
//             4 = the pad's measured round trip (ms u32 LE), 5 = the game page sends the pad away
//             (reason u32 LE: BYE_REPLACED or BYE_KICKED)
const BYE_REPLACED = 1, BYE_KICKED = 2;
function encodeInputPacket(seq, mask) {
  const b = new Uint8Array(5);
  b[0] = 1;
  b[1] = seq & 0xff;
  b[2] = (seq >>> 8) & 0xff;
  b[3] = mask & 0xff;
  b[4] = (mask >>> 8) & 0xff;
  return b;
}

function encodePingPacket(type, stamp) {
  const b = new Uint8Array(5);
  const dv = new DataView(b.buffer);
  b[0] = type;
  dv.setUint32(1, stamp >>> 0, true);
  return b;
}

function decodePacket(data) {
  const u = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (u.byteLength < 5) return null;
  if (u[0] === 1) return { type: 'in', seq: u[1] | (u[2] << 8), mask: u[3] | (u[4] << 8) };
  if (u[0] >= 2 && u[0] <= 5) {
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    return { type: ['ping', 'pong', 'rtt', 'bye'][u[0] - 2], stamp: dv.getUint32(1, true) };
  }
  return null;
}

function isNewerSeq(seq, last) {
  if (last < 0) return true;
  const diff = (seq - last) & 0xffff;
  return diff > 0 && diff < 0x8000;
}

function wsOrigin(httpOrigin = location.origin) {
  return httpOrigin.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
}

const RTC_CONFIG = {
  iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
};

/** Probe whether the current origin exposes the Phone Pad signaling endpoint (Cloudflare Worker or serve.mjs). */
export async function probePadBackend() {
  try {
    const r = await fetch(new URL('./api/pad/info', location.href), { cache: 'no-store' });
    if (!r.ok) return { available: false, mode: null, baseOrigin: location.origin };
    const info = await r.json();
    if (!info || !info.ok) return { available: false, mode: null, baseOrigin: location.origin };
    return {
      available: true,
      mode: info.mode || 'cloudflare', // 'lan' | 'cloudflare'
      baseOrigin: info.lanOrigin || location.origin,
      // the local server answers this computer only: no phone can reach the pad page (serve.mjs)
      loopbackOnly: info.loopbackOnly === true,
    };
  } catch {
    return { available: false, mode: null, baseOrigin: location.origin };
  }
}

// ============================================================================ DESKTOP HOST
const KEY_KEY = 'mbac-pad-key';       // sessionStorage: this tab's host key (its room code follows from it), kept over a reload
const PAIRED_KEY = 'mbac-pad-paired'; // sessionStorage: a phone has been connected on that code
const store = {
  get(k) { try { return sessionStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v === null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, v); } catch { /* no storage */ } },
};

/** The game page gives a phone this long to open its direct connection before forgetting the try. */
const CAND_WAIT_MS = 15000;
/**
 * The game page's room socket: after this many tries in a row that did not hold, it stops and
 * says so (opening the Phone pads dialog tries again). A page left open must not ask for ever.
 */
const HOST_RETRY_MAX = 8;
const retryDelay = (n) => Math.min(30000, Math.round(1500 * 1.6 ** n));

/**
 * Desktop Phone Pad host managing Player 1 and Player 2 phone connections simultaneously.
 * Dispatches reserved non-colliding key events for each slot and cleans up on disconnect.
 *
 *   resume   keep the host key, and so the room code, over a reload of this tab
 *            (sessionStorage), so phones that were paired find the game page again without a
 *            new scan; `shouldResume` then says whether to start() at load
 *   onPause  (player) => true when the page dealt with a pad's Pause itself (no key is sent)
 */
export function createPadHost({ onStatus = null, onInput = null, onPause = null, resume = false } = {}) {
  const kept = resume ? String(store.get(KEY_KEY) || '') : '';
  const shouldResume = HOST_KEY_RE.test(kept) && store.get(PAIRED_KEY) === '1';
  let key = HOST_KEY_RE.test(kept) ? kept : randomRoomCode(20);
  let room = roomCodeForKey(key);
  if (resume) store.set(KEY_KEY, key);
  let backend = { available: false, mode: null, baseOrigin: location.origin, loopbackOnly: false };
  let ws = null;
  let running = false;
  let replaced = false; // another tab took this room's host place: no reconnecting by itself
  let lost = false;     // the room socket would not hold: stopped asking (see HOST_RETRY_MAX)
  let wsFails = 0;
  let reconnectTimer = 0;
  let watchdogTimer = 0;
  const lan = () => backend.mode === 'lan';

  let keysFor = null, keysOf = null;
  const resolveCode = (player, bitName) => {
    try {
      const c = currentControls();
      if (!keysFor || c !== keysOf) { keysFor = remoteKeys(c); keysOf = c; }
    } catch { if (!keysFor) keysFor = remoteKeys(null); }
    const action = bitName === 'PAUSE' ? 'PAUSE' : `P${player}.${bitName}`;
    return keysFor[action] || null;
  };
  const sendKey = (code, down) => {
    if (!code) return;
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true, cancelable: true }));
  };

  const makeSlot = (player) => ({
    player,
    connected: false,
    transport: null, // 'p2p' | 'lan' | null
    rttMs: null,
    mask: 0,
    lastSeq: -1,
    lastSeen: 0,
    pc: null,
    dc: null,
    pauseTimer: 0,
    id: null,              // the pad page that holds the slot (its own random id)
    roomId: null,          // the pad page that is in the room for this player just now
    // a phone whose direct connection is being set up: { id, pc, dc, timer }. It takes the slot
    // when its channel opens, and not before: one that cannot get through changes nothing
    cand: null,
    dismissed: new Map(),  // pad id -> 'kick' | 'replaced': told again if it comes back by itself
  });
  const slots = { 1: makeSlot(1), 2: makeSlot(2) };

  const emitStatus = () => {
    if (!onStatus) return;
    const view = (s) => ({ connected: s.connected, transport: s.transport, rttMs: s.rttMs, pending: !s.connected && !!s.cand });
    onStatus({
      room,
      running,
      replaced,
      lost,
      available: backend.available,
      mode: backend.mode,
      baseOrigin: backend.baseOrigin,
      loopbackOnly: !!backend.loopbackOnly,
      wsOpen: !!(ws && ws.readyState === WebSocket.OPEN),
      slots: { 1: view(slots[1]), 2: view(slots[2]) },
    });
  };

  const applyMask = (slot, nextMask) => {
    const prev = slot.mask;
    if (prev === nextMask) return;
    slot.mask = nextMask;
    for (let i = 0; i < PAD_BITS.length; i++) {
      const bit = 1 << i;
      const was = !!(prev & bit);
      const now = !!(nextMask & bit);
      if (was === now) continue;
      const name = PAD_BITS[i];
      if (name === 'PAUSE') {
        if (now) {
          // the page may deal with it itself (resume a page pause); otherwise the game gets the key
          let handled = false;
          try { handled = !!onPause && onPause(slot.player) === true; } catch { handled = false; }
          if (handled) continue;
          clearTimeout(slot.pauseTimer);
          const code = resolveCode(slot.player, 'PAUSE');
          sendKey(code, true);
          slot.pauseTimer = setTimeout(() => { slot.pauseTimer = 0; sendKey(code, false); }, 75);
        }
        continue;
      }
      const code = resolveCode(slot.player, name);
      sendKey(code, now);
      if (now && onInput) onInput(slot.player, performance.now());
    }
  };

  const closeRtc = (slot) => {
    if (slot.dc) { try { slot.dc.close(); } catch {} slot.dc = null; }
    if (slot.pc) { try { slot.pc.close(); } catch {} slot.pc = null; }
  };

  const closeCand = (slot) => {
    const c = slot.cand;
    slot.cand = null;
    if (!c) return;
    clearTimeout(c.timer);
    try { if (c.dc) c.dc.close(); } catch {}
    try { if (c.pc) c.pc.close(); } catch {}
  };

  // The phone that holds the slot is gone (its keys are released). A phone still setting up
  // its connection (slot.cand) is not touched.
  const resetSlot = (slot) => {
    applyMask(slot, 0);
    closeRtc(slot);
    slot.connected = false;
    slot.transport = null;
    slot.rttMs = null;
    slot.lastSeq = -1;
    slot.lastSeen = 0;
  };

  const wsSend = (obj) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };

  // Send the pad that holds a slot away ('kick' by the Disconnect button, 'replaced' by another
  // phone taking the slot). A pad on the direct connection has no socket in the room, and the
  // channel may lose a packet: the notice goes three times before the channel closes, and the
  // pad's id is remembered, so that if it missed all three and comes back by itself it is told
  // again through the room instead of getting the slot back.
  const dismiss = (slot, why) => {
    if (slot.id) {
      slot.dismissed.set(slot.id, why);
      if (slot.dismissed.size > 16) slot.dismissed.delete(slot.dismissed.keys().next().value);
    }
    const dc = slot.dc, pc = slot.pc;
    slot.dc = null;
    slot.pc = null;
    if (dc && dc.readyState === 'open') {
      const bye = encodePingPacket(5, why === 'kick' ? BYE_KICKED : BYE_REPLACED);
      const say = () => { try { if (dc.readyState === 'open') dc.send(bye); } catch {} };
      say();
      setTimeout(say, 50);
      setTimeout(say, 120);
      setTimeout(() => { try { dc.close(); } catch {} try { if (pc) pc.close(); } catch {} }, 260);
    } else {
      try { if (dc) dc.close(); } catch {}
      try { if (pc) pc.close(); } catch {}
    }
    slot.id = null;
  };

  const markPaired = () => { if (resume) store.set(PAIRED_KEY, '1'); };

  // A phone has asked for the slot through the room (Cloudflare: the room only introduces the
  // two ends). Until its channel opens the slot stays as it is.
  const newCand = (slot, id) => {
    closeCand(slot);
    const cand = { id, pc: null, dc: null, timer: 0, remoteSet: false, iceQueue: [] };
    cand.timer = setTimeout(() => { if (slot.cand === cand) { closeCand(slot); emitStatus(); } }, CAND_WAIT_MS);
    slot.cand = cand;
    return cand;
  };

  const setupRtcForOffer = async (slot, cand, sdp) => {
    const hadPc = !!cand.pc;
    try { if (cand.dc) cand.dc.close(); } catch {}
    try { if (cand.pc) cand.pc.close(); } catch {}
    cand.dc = null;
    cand.pc = null;
    cand.remoteSet = false;
    if (hadPc) cand.iceQueue.length = 0;
    if (typeof RTCPeerConnection !== 'function') return;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    cand.pc = pc;
    pc.onicecandidate = (ev) => {
      if (ev.candidate && ((slot.cand === cand && cand.pc === pc) || slot.pc === pc)) wsSend({ t: 'ice', to: slot.player, c: ev.candidate });
    };
    pc.ondatachannel = (ev) => {
      const dc = ev.channel;
      dc.binaryType = 'arraybuffer';
      cand.dc = dc;
      dc.onopen = () => {
        if (slot.cand !== cand) return;
        // through: now it takes the slot. Another phone that held it is told and stops.
        clearTimeout(cand.timer);
        slot.cand = null;
        if (slot.dc && slot.id && cand.id && slot.id !== cand.id) dismiss(slot, 'replaced');
        resetSlot(slot);
        slot.pc = pc;
        slot.dc = dc;
        slot.id = cand.id;
        slot.connected = true;
        slot.transport = 'p2p';
        slot.lastSeen = performance.now();
        markPaired();
        emitStatus();
      };
      dc.onmessage = (m) => {
        if (slot.dc !== dc) return;
        slot.lastSeen = performance.now();
        const pkt = decodePacket(m.data);
        if (!pkt) return;
        if (pkt.type === 'in') {
          if (isNewerSeq(pkt.seq, slot.lastSeq)) {
            slot.lastSeq = pkt.seq;
            applyMask(slot, pkt.mask);
          }
        } else if (pkt.type === 'ping') {
          try { dc.send(encodePingPacket(3, pkt.stamp)); } catch {}
        } else if (pkt.type === 'rtt') {
          slot.rttMs = pkt.stamp;
          emitStatus();
        }
      };
      dc.onclose = () => {
        if (slot.dc === dc) {
          slot.dc = null;
          resetSlot(slot);
          emitStatus();
        } else if (slot.cand === cand) {
          closeCand(slot);
          emitStatus();
        }
      };
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st !== 'failed' && st !== 'closed' && st !== 'disconnected') return;
      if (slot.pc === pc) {
        resetSlot(slot);
        emitStatus();
      } else if (slot.cand === cand && cand.pc === pc && st === 'failed') {
        closeCand(slot);
        emitStatus();
      }
    };
    try {
      await pc.setRemoteDescription(sdp);
      if (slot.cand !== cand || cand.pc !== pc) return;
      cand.remoteSet = true;
      for (const c of cand.iceQueue.splice(0)) pc.addIceCandidate(c).catch(() => {});
      const ans = await pc.createAnswer();
      if (slot.cand !== cand || cand.pc !== pc) return;
      await pc.setLocalDescription(ans);
      if (slot.cand !== cand || cand.pc !== pc) return;
      wsSend({ t: 'answer', to: slot.player, sdp: pc.localDescription });
    } catch {
      if (slot.cand === cand && cand.pc === pc) { closeCand(slot); emitStatus(); }
    }
  };

  const handleWsMessage = (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.t === 'replaced' && msg.p === undefined) {
      // another tab of the game opened this room as its host: leave it to that tab. Only the
      // room says this: whatever a pad sends reaches here stamped with its player (p).
      replaced = true;
      running = false;
      clearTimeout(reconnectTimer);
      clearInterval(watchdogTimer);
      if (ws) { const old = ws; ws = null; try { old.close(1000, 'replaced'); } catch {} }
      for (const p of [1, 2]) { closeCand(slots[p]); resetSlot(slots[p]); slots[p].roomId = null; }
      emitStatus();
      return;
    }
    const p = msg.p === 1 || msg.p === 2 ? msg.p : null;
    const slot = p ? slots[p] : null;
    if (!slot) return;
    if (msg.t === 'join') {
      wsFails = 0; // the room is there and answering
      const id = typeof msg.id === 'string' && msg.id ? msg.id : null;
      const auto = msg.auto === true;
      slot.roomId = id;
      // a pad that was sent away and is back without anyone asking for it: tell it again
      if (auto && id && slot.dismissed.has(id)) { wsSend({ t: slot.dismissed.get(id), to: p }); return; }
      const direct = slot.transport === 'p2p' && slot.dc && slot.dc.readyState === 'open';
      // the slot is held by another phone on the direct connection: a new scan may take it,
      // a phone coming back by itself does not
      if (direct && id && slot.id && id !== slot.id && auto) { wsSend({ t: 'replaced', to: p }); return; }
      if (id) slot.dismissed.delete(id);
      if (!lan()) {
        // Cloudflare: nothing changes until this phone's direct connection is open
        newCand(slot, id);
        emitStatus();
        return;
      }
      resetSlot(slot);
      slot.id = id;
      slot.connected = true;
      slot.transport = 'lan';
      slot.lastSeen = performance.now();
      markPaired();
      emitStatus();
    } else if (msg.t === 'leave') {
      slot.roomId = null;
      if (!lan()) {
        // a pad leaves the room as soon as its direct connection is open, so this says nothing
        // about the phone that holds the slot. One that left before it got through is given a
        // moment (the channel may be opening just now) and then forgotten.
        const cand = slot.cand;
        if (cand) {
          clearTimeout(cand.timer);
          cand.timer = setTimeout(() => { if (slot.cand === cand) { closeCand(slot); emitStatus(); } }, 1500);
        }
        return;
      }
      resetSlot(slot);
      emitStatus();
    } else if (msg.t === 'offer' && msg.sdp) {
      if (lan()) return;
      setupRtcForOffer(slot, slot.cand || newCand(slot, slot.roomId), msg.sdp);
      emitStatus();
    } else if (msg.t === 'ice' && msg.c) {
      const cand = slot.cand;
      if (cand && cand.pc && cand.remoteSet) cand.pc.addIceCandidate(msg.c).catch(() => {});
      else if (cand) { if (cand.iceQueue.length < 64) cand.iceQueue.push(msg.c); }
      else if (slot.pc && slot.pc.remoteDescription) slot.pc.addIceCandidate(msg.c).catch(() => {});
    } else if (!lan()) {
      // On Cloudflare the room carries the introduction only: no input, pings or timings.
    } else if (msg.t === 'in') {
      slot.lastSeen = performance.now();
      if (!slot.connected) {
        slot.connected = true;
        slot.transport = 'lan';
        markPaired();
        emitStatus();
      }
      if (isNewerSeq(msg.seq, slot.lastSeq)) {
        slot.lastSeq = msg.seq;
        applyMask(slot, msg.m | 0);
      }
    } else if (msg.t === 'rtt' && Number.isFinite(msg.ms)) {
      slot.rttMs = Math.round(msg.ms);
      emitStatus();
    } else if (msg.t === 'ping') {
      slot.lastSeen = performance.now();
      wsSend({ t: 'pong', to: p, ts: msg.ts });
    }
  };

  const giveUp = () => {
    running = false;
    lost = true;
    clearTimeout(reconnectTimer);
    clearInterval(watchdogTimer);
    emitStatus();
  };

  const connectWs = () => {
    if (!running || !backend.available) return;
    if (ws) { try { ws.close(); } catch {} ws = null; }
    const url = `${wsOrigin()}/api/pad/room/${room}?v=2&role=host&key=${key}`;
    const sock = new WebSocket(url);
    ws = sock;
    let openedAt = 0;
    sock.onopen = () => { if (ws === sock) { openedAt = performance.now(); emitStatus(); } };
    sock.onmessage = (ev) => { if (ws === sock && typeof ev.data === 'string') handleWsMessage(ev.data); };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      for (const p of [1, 2]) {
        slots[p].roomId = null;
        if (slots[p].transport !== 'p2p') resetSlot(slots[p]);
      }
      emitStatus();
      if (!running) return;
      // a socket that held for a while was a real one: start counting again
      if (openedAt && performance.now() - openedAt > 10000) wsFails = 0;
      if (wsFails >= HOST_RETRY_MAX) { giveUp(); return; }
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectWs, retryDelay(wsFails++));
    };
    sock.onerror = () => {};
  };

  const startWatchdog = () => {
    clearInterval(watchdogTimer);
    watchdogTimer = setInterval(() => {
      const now = performance.now();
      let changed = false;
      for (const p of [1, 2]) {
        const s = slots[p];
        if (s.connected && s.lastSeen && now - s.lastSeen > 6500) {
          resetSlot(s);
          changed = true;
        }
      }
      if (changed) emitStatus();
    }, 2000);
  };

  const start = async () => {
    backend = await probePadBackend();
    if (!backend.available) { emitStatus(); return backend; }
    if (!running) {
      running = true;
      replaced = false;
      lost = false;
      wsFails = 0;
      startWatchdog();
      connectWs();
    }
    emitStatus();
    return backend;
  };

  const stop = () => {
    running = false;
    clearTimeout(reconnectTimer);
    clearInterval(watchdogTimer);
    if (ws) { try { ws.close(); } catch {} ws = null; }
    for (const p of [1, 2]) { closeCand(slots[p]); resetSlot(slots[p]); slots[p].roomId = null; }
    emitStatus();
  };

  const disconnectPlayer = (p) => {
    const slot = slots[p];
    if (!slot) return;
    wsSend({ t: 'kick', to: p }); // reaches a pad that is in the room (LAN relay, or still connecting)
    if (slot.cand && slot.cand.id) slot.dismissed.set(slot.cand.id, 'kick');
    closeCand(slot);
    dismiss(slot, 'kick');        // reaches a pad on the direct connection
    resetSlot(slot);
    emitStatus();
  };

  const newRoom = () => {
    key = randomRoomCode(20);
    room = roomCodeForKey(key);
    if (resume) { store.set(KEY_KEY, key); store.set(PAIRED_KEY, null); }
    for (const p of [1, 2]) {
      const s = slots[p];
      closeCand(s);
      s.id = null;
      s.roomId = null;
      s.dismissed.clear();
      resetSlot(s);
    }
    replaced = false;
    lost = false;
    wsFails = 0;
    if (backend.available && !running) { running = true; startWatchdog(); }
    if (running) connectWs();
    emitStatus();
    return room;
  };

  const padUrl = (player, lang = null) => {
    const base = new URL('./pad.html', `${backend.baseOrigin}${location.pathname}`);
    base.hash = `room=${room}&p=${player}${lang === 'en' || lang === 'ja' ? `&lang=${lang}` : ''}`;
    return base.href;
  };

  window.addEventListener('blur', () => { applyMask(slots[1], 0); applyMask(slots[2], 0); });
  window.addEventListener('pagehide', stop);

  return {
    start,
    stop,
    newRoom,
    disconnectPlayer,
    padUrl,
    shouldResume,
    get room() { return room; },
    get running() { return running; },
    get connectedCount() { return (slots[1].connected ? 1 : 0) + (slots[2].connected ? 1 : 0); },
    releaseAll() { applyMask(slots[1], 0); applyMask(slots[2], 0); },
  };
}

// ============================================================================ PHONE CLIENT
/** A direct connection that has answered nothing for this long is taken to be dead. */
const DIRECT_SILENCE_MS = 5500;
/**
 * On Cloudflare the room only introduces the two ends. A pad whose direct connection is not open
 * this long after it asked stops, leaves the room and says so: it does not try again by itself.
 */
const DIRECT_WAIT_MS = 10000;
/**
 * How many times in a row a pad comes back by itself (lost connection, restarting server) before
 * it stops and asks for Retry. An open direct connection, a game page heard on the LAN, or a
 * person's Retry / scan / player switch starts the count again. Every try costs the server
 * requests, so a phone left on the page must not go on for ever.
 */
const AUTO_MAX = 6;
const TEXT_NO_DIRECT = "Couldn't connect directly. Check that both devices are on the same Wi-Fi.";
const TEXT_NO_RTC = 'This browser cannot make the direct connection the pad needs.';
const TEXT_OLD_CODE = 'This code is not valid. Scan the code on the game page again.';
const TEXT_LOST = 'Lost the connection to the game. Tap Retry to try again.';

/**
 * Phone pad client.
 *
 * States: 'connecting' | 'waiting' (in the room, no game page there: sends nothing) | 'p2p' |
 * 'lan' | 'disconnected' (coming back by itself) | 'nodirect' | 'kicked' | 'replaced' | 'error'.
 * The last four stay until the person presses Retry (or scans again).
 */
export function createPadClient({ room, player = 1, onState = null } = {}) {
  const myId = randomRoomCode(10); // this pad page, so the room and the game page can tell phones apart
  let code = cleanRoomCode(room);
  let slot = player === 2 ? 2 : 1;
  let mask = 0;
  let seq = 0;
  let ws = null;
  let pc = null;
  let dc = null;
  let backendMode = null;
  let state = 'connecting';
  let errorText = '';
  let errorCode = '';
  let rttMs = null;
  let closed = false;
  let hostHere = null;   // true / false as the room says; null while it has not said
  let directHeard = 0;   // when the direct connection last delivered anything
  let connGen = 0;
  let autoCount = 0;     // times in a row it has come back by itself (see AUTO_MAX)
  let pingTimer = 0;
  let keepaliveTimer = 0;
  let resendTimer = 0;
  let reconnectTimer = 0;
  let upgradeTimer = 0;
  let directTimer = 0;
  let pendingPing = new Map();
  let pingId = 0;

  const emit = () => {
    if (onState) onState({ room: code, player: slot, state, rttMs, error: errorText, errorCode });
  };

  const clearTimers = () => {
    clearInterval(pingTimer);
    clearInterval(keepaliveTimer);
    clearTimeout(resendTimer);
    clearTimeout(reconnectTimer);
    clearTimeout(upgradeTimer);
    clearTimeout(directTimer);
  };

  let remoteSet = false;
  let pendingIce = [];

  const closeRtc = () => {
    remoteSet = false;
    pendingIce.length = 0;
    if (dc) { try { dc.close(); } catch {} dc = null; }
    if (pc) { try { pc.close(); } catch {} pc = null; }
  };

  const directOpen = () => !!dc && dc.readyState === 'open';
  const roomOpen = () => !!ws && ws.readyState === WebSocket.OPEN;
  // The LAN server relays the pad's input itself; on Cloudflare the room carries no input.
  const lan = () => backendMode === 'lan';
  const relaying = () => lan() && roomOpen() && hostHere !== false;

  const sendCurrent = (increment = true) => {
    if (increment) seq = (seq + 1) & 0xffff;
    if (directOpen()) {
      try { dc.send(encodeInputPacket(seq, mask)); return; } catch {}
    }
    if (relaying()) {
      try { ws.send(JSON.stringify({ t: 'in', seq, m: mask })); } catch {}
    }
  };

  const setMask = (nextMask) => {
    nextMask &= 0x3ff;
    if (nextMask === mask) return;
    mask = nextMask;
    sendCurrent(true);
    // Over unordered UDP, send one quick duplicate 28 ms later so a single lost Wi-Fi frame never sticks.
    if (directOpen()) {
      clearTimeout(resendTimer);
      resendTimer = setTimeout(() => {
        if (directOpen()) sendCurrent(false);
      }, 28);
    }
  };

  const pulsePause = () => {
    setMask(mask | PAD_BIT.PAUSE);
    setTimeout(() => setMask(mask & ~PAD_BIT.PAUSE), 80);
  };

  // Stopped until the person asks again: 'kicked', 'replaced', 'nodirect' or 'error'.
  const finish = (why, text = '', codeKey = '') => {
    closed = true;
    connGen++;
    clearTimers();
    closeRtc();
    if (ws) { const old = ws; ws = null; try { old.close(1000, 'bye'); } catch {} }
    mask = 0;
    rttMs = null;
    state = why;
    errorText = text;
    errorCode = codeKey;
    emit();
  };

  // Come back by itself, a little later each time, and not for ever.
  const comeBack = () => {
    if (closed) return;
    if (autoCount >= AUTO_MAX) { finish('error', TEXT_LOST, 'lost'); return; }
    state = 'disconnected';
    rttMs = null;
    emit();
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => connect(true), Math.min(20000, Math.round(1500 * 1.6 ** autoCount)));
  };

  // The direct connection is gone (closed, or silent too long): ask again through the room if
  // its socket is still open, otherwise go back to the room.
  const directLost = () => {
    closeRtc();
    clearTimeout(directTimer);
    if (closed) return;
    rttMs = null;
    if (!roomOpen()) { comeBack(); return; }
    if (hostHere === false) { state = 'waiting'; emit(); return; }
    state = lan() ? 'lan' : 'connecting';
    emit();
    startP2pUpgrade();
  };

  const startP2pUpgrade = async () => {
    if (lan() || closed) return;
    if (directOpen()) return;
    if (typeof RTCPeerConnection !== 'function') { finish('nodirect', TEXT_NO_RTC, 'no_rtc'); return; }
    closeRtc();
    clearTimeout(directTimer);
    directTimer = setTimeout(() => { if (!closed && !directOpen()) finish('nodirect', TEXT_NO_DIRECT, 'no_direct'); }, DIRECT_WAIT_MS);
    const conn = new RTCPeerConnection(RTC_CONFIG);
    pc = conn;
    const chan = conn.createDataChannel('pad', { ordered: false, maxRetransmits: 0 });
    chan.binaryType = 'arraybuffer';
    dc = chan;

    conn.onicecandidate = (ev) => {
      if (ev.candidate && pc === conn && roomOpen()) {
        ws.send(JSON.stringify({ t: 'ice', c: ev.candidate }));
      }
    };
    conn.onconnectionstatechange = () => {
      if (pc !== conn || dc !== chan || conn.connectionState !== 'failed') return;
      if (state === 'p2p') directLost();
      else if (!closed) finish('nodirect', TEXT_NO_DIRECT, 'no_direct');
    };
    chan.onopen = () => {
      if (dc !== chan || closed) return;
      clearTimeout(directTimer);
      autoCount = 0;
      state = 'p2p';
      directHeard = performance.now();
      sendCurrent(true);
      emit();
      // The introduction is over: leave the room, so that it sleeps.
      setTimeout(() => {
        if (dc === chan && chan.readyState === 'open' && ws) {
          const old = ws;
          ws = null;
          try { old.close(1000, 'upgraded-p2p'); } catch {}
        }
      }, 400);
    };
    chan.onmessage = (ev) => {
      if (dc !== chan) return;
      directHeard = performance.now();
      const pkt = decodePacket(ev.data);
      if (!pkt) return;
      if (pkt.type === 'pong') {
        const sent = pendingPing.get(pkt.stamp);
        if (sent !== undefined) {
          pendingPing.delete(pkt.stamp);
          rttMs = Math.max(1, Math.round(performance.now() - sent));
          try { chan.send(encodePingPacket(4, rttMs)); } catch {}
          emit();
        }
      } else if (pkt.type === 'bye') {
        finish(pkt.stamp === BYE_KICKED ? 'kicked' : 'replaced');
      }
    };
    chan.onclose = () => {
      if (dc !== chan) return;
      dc = null;
      if (state === 'p2p') directLost();
    };
    try {
      const offer = await conn.createOffer();
      if (pc !== conn || closed) return;
      await conn.setLocalDescription(offer);
      if (pc === conn && !closed && roomOpen()) {
        ws.send(JSON.stringify({ t: 'offer', sdp: conn.localDescription }));
      }
    } catch {
      if (pc === conn && !closed) finish('nodirect', TEXT_NO_DIRECT);
    }
  };

  const startLoops = () => {
    clearInterval(pingTimer);
    clearInterval(keepaliveTimer);
    pingTimer = setInterval(() => {
      if (directOpen() && state === 'p2p' && performance.now() - directHeard > DIRECT_SILENCE_MS) { directLost(); return; }
      // nothing goes through the room on Cloudflare, nor while waiting for the game page
      if (!directOpen() && !relaying()) return;
      const id = (++pingId) >>> 0;
      const now = performance.now();
      pendingPing.set(id, now);
      if (pendingPing.size > 8) pendingPing.delete(pendingPing.keys().next().value);
      if (directOpen()) {
        try { dc.send(encodePingPacket(2, id)); } catch {}
      } else {
        try { ws.send(JSON.stringify({ t: 'ping', ts: id })); } catch {}
      }
    }, 2000);
    keepaliveTimer = setInterval(() => {
      if (directOpen() || relaying()) sendCurrent(false);
    }, 1500);
  };

  // What the room says about the game page: there (again) or gone.
  const hostChanged = (on) => {
    hostHere = on;
    clearTimeout(upgradeTimer);
    if (closed || directOpen()) return;
    if (on) {
      if (lan()) {
        autoCount = 0;
        state = 'lan';
        emit();
        sendCurrent(true);
        return;
      }
      state = 'connecting';
      emit();
      startP2pUpgrade();
    } else {
      closeRtc();
      clearTimeout(directTimer);
      rttMs = null;
      pendingPing.clear();
      state = 'waiting';
      emit();
    }
  };

  // `auto`: coming back by itself after a lost connection, not because someone scanned a code,
  // pressed Retry or switched player. It never takes the player from another phone.
  const connect = async (auto = false) => {
    if (closed) return;
    const gen = ++connGen;
    clearTimers();
    closeRtc();
    if (ws) { const old = ws; ws = null; try { old.close(); } catch {} }
    if (!code) { state = 'error'; errorText = 'Missing room code'; errorCode = 'missing_code'; emit(); return; }
    // a code of another shape is from an older page or mistyped: no server is asked about it
    if (!ROOM_CODE_RE.test(code)) { state = 'error'; errorText = TEXT_OLD_CODE; errorCode = 'old_code'; emit(); return; }
    if (auto) autoCount++; else autoCount = 0;
    state = 'connecting';
    errorText = '';
    errorCode = '';
    rttMs = null;
    hostHere = null;
    emit();

    const info = await probePadBackend();
    if (gen !== connGen || closed) return;
    if (!info.available) {
      // a server that is restarting is back in a few seconds: a pad coming back by itself
      // tries a few more times before it gives up and asks for Retry
      if (auto) { comeBack(); return; }
      state = 'error';
      errorText = 'Controller server not available on this host.';
      errorCode = 'no_server';
      emit();
      return;
    }
    backendMode = info.mode;

    const url = `${wsOrigin()}/api/pad/room/${code}?v=2&role=pad&player=${slot}&id=${myId}&auto=${auto ? 1 : 0}`;
    const sock = new WebSocket(url);
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      state = lan() ? 'lan' : 'connecting';
      emit();
      startLoops();
      // the room says at once whether the game page is there; one that does not say is taken
      // to have it
      upgradeTimer = setTimeout(() => {
        if (ws !== sock || hostHere !== null) return;
        sendCurrent(true);
        startP2pUpgrade();
      }, 700);
    };
    sock.onmessage = (ev) => {
      if (ws !== sock || typeof ev.data !== 'string') return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t === 'host') {
        hostChanged(msg.on === true);
      } else if (msg.t === 'host-gone') {
        hostChanged(false);
      } else if (msg.t === 'pong') {
        if (!lan()) return;
        const sent = pendingPing.get(msg.ts);
        if (sent !== undefined) {
          pendingPing.delete(msg.ts);
          rttMs = Math.max(1, Math.round(performance.now() - sent));
          if (roomOpen()) ws.send(JSON.stringify({ t: 'rtt', ms: rttMs }));
          emit();
        }
      } else if (msg.t === 'answer' && pc && msg.sdp) {
        const target = pc;
        target.setRemoteDescription(msg.sdp).then(() => {
          if (pc !== target) return;
          remoteSet = true;
          for (const c of pendingIce.splice(0)) target.addIceCandidate(c).catch(() => {});
        }).catch(() => {});
      } else if (msg.t === 'ice' && pc && msg.c) {
        if (remoteSet) pc.addIceCandidate(msg.c).catch(() => {});
        else if (pendingIce.length < 64) pendingIce.push(msg.c);
      } else if (msg.t === 'kick') {
        finish('kicked');
      } else if (msg.t === 'replaced') {
        finish('replaced');
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      if (directOpen()) return; // it left the room itself once the direct connection was open
      if (closed) return;
      closeRtc();
      clearTimeout(directTimer);
      comeBack();
    };
    sock.onerror = () => {};
  };

  const switchPlayer = (nextPlayer) => {
    const target = nextPlayer === 2 ? 2 : 1;
    if (target === slot) return;
    setMask(0);
    slot = target;
    closed = false;
    connect(false);
  };

  const disconnect = () => {
    setMask(0);
    closed = true;
    connGen++;
    clearTimers();
    closeRtc();
    if (ws) { try { ws.close(1000, 'bye'); } catch {} ws = null; }
    state = 'disconnected';
    emit();
  };

  window.addEventListener('pagehide', disconnect);
  // back from the bfcache: a page that was only put away connects again
  window.addEventListener('pageshow', (e) => { if (e.persisted && state === 'disconnected') { closed = false; connect(true); } });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') { setMask(0); return; }
    // a phone coming back from the background has heard nothing for as long as it was away:
    // that silence says nothing about the game page
    directHeard = performance.now();
  });

  connect(false);
  return {
    setMask,
    pulsePause,
    switchPlayer,
    reconnect() { closed = false; connect(false); },
    disconnect,
    get player() { return slot; },
    get room() { return code; },
  };
}
