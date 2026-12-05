// 2-Player QR Phone Controller transport + key-injection bridge for Act Cadenza Ver.B.
//
// Works over both:
//   - Cloudflare Workers (Durable Object signaling -> automatic WebRTC UDP P2P over local Wi-Fi,
//     with automatic WebSocket relay fallback if Wi-Fi AP isolation blocks P2P)
//   - Local LAN serve.mjs (built-in WebSocket relay straight over local Wi-Fi, ~1-3 ms)
//
// Zero WASM rebuild: reserves 19 unused DIK scancodes (9 for P1, 9 for P2, 1 shared PAUSE)
// via remoteRuntimeText() appended to host.controlsText when phone pads are active.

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

// Binary wire packet (4 bytes on UDP DataChannel or WebSocket):
//   [0] type: 1 = input state (seq u16 LE + mask u16 LE -> 5 bytes), 2 = ping (ts u32 LE), 3 = pong (ts u32 LE)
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
  if (u[0] === 2 || u[0] === 3 || u[0] === 4) {
    const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
    return { type: u[0] === 2 ? 'ping' : u[0] === 3 ? 'pong' : 'rtt', stamp: dv.getUint32(1, true) };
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
    };
  } catch {
    return { available: false, mode: null, baseOrigin: location.origin };
  }
}

// ============================================================================ DESKTOP HOST
/**
 * Desktop Phone Pad host managing Player 1 and Player 2 phone connections simultaneously.
 * Dispatches reserved non-colliding key events for each slot and cleans up on disconnect.
 */
export function createPadHost({ onStatus = null, onInput = null } = {}) {
  let room = randomRoomCode(6);
  let backend = { available: false, mode: null, baseOrigin: location.origin };
  let ws = null;
  let running = false;
  let reconnectTimer = 0;
  let watchdogTimer = 0;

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
    transport: null, // 'p2p' | 'relay' | 'lan' | null
    rttMs: null,
    mask: 0,
    lastSeq: -1,
    lastSeen: 0,
    pc: null,
    dc: null,
    pauseTimer: 0,
  });
  const slots = { 1: makeSlot(1), 2: makeSlot(2) };

  const emitStatus = () => {
    if (!onStatus) return;
    onStatus({
      room,
      running,
      available: backend.available,
      mode: backend.mode,
      baseOrigin: backend.baseOrigin,
      wsOpen: !!(ws && ws.readyState === WebSocket.OPEN),
      slots: {
        1: { connected: slots[1].connected, transport: slots[1].transport, rttMs: slots[1].rttMs },
        2: { connected: slots[2].connected, transport: slots[2].transport, rttMs: slots[2].rttMs },
      },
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

  const setupRtcForOffer = async (slot, sdp) => {
    closeRtc(slot);
    if (typeof RTCPeerConnection !== 'function') return;
    const pc = new RTCPeerConnection(RTC_CONFIG);
    slot.pc = pc;
    pc.onicecandidate = (ev) => {
      if (ev.candidate) wsSend({ t: 'ice', to: slot.player, c: ev.candidate });
    };
    pc.ondatachannel = (ev) => {
      const dc = ev.channel;
      dc.binaryType = 'arraybuffer';
      slot.dc = dc;
      dc.onopen = () => {
        if (slot.dc !== dc) return;
        slot.connected = true;
        slot.transport = 'p2p';
        slot.lastSeen = performance.now();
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
        if (slot.dc !== dc) return;
        slot.dc = null;
        if (slot.transport === 'p2p') {
          resetSlot(slot);
          emitStatus();
        }
      };
    };
    pc.onconnectionstatechange = () => {
      if (slot.pc !== pc) return;
      if ((pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected')
        && slot.transport === 'p2p') {
        resetSlot(slot);
        emitStatus();
      }
    };
    try {
      await pc.setRemoteDescription(sdp);
      const ans = await pc.createAnswer();
      await pc.setLocalDescription(ans);
      wsSend({ t: 'answer', to: slot.player, sdp: pc.localDescription });
    } catch {
      closeRtc(slot);
    }
  };

  const handleWsMessage = (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const p = msg.p === 1 || msg.p === 2 ? msg.p : null;
    const slot = p ? slots[p] : null;
    if (msg.t === 'join' && slot) {
      resetSlot(slot);
      slot.connected = true;
      slot.transport = backend.mode === 'lan' ? 'lan' : 'relay';
      slot.lastSeen = performance.now();
      emitStatus();
    } else if (msg.t === 'leave' && slot) {
      // If P2P DataChannel is already open, the phone intentionally closed its signaling WS!
      if (slot.transport === 'p2p' && slot.dc && slot.dc.readyState === 'open') return;
      resetSlot(slot);
      emitStatus();
    } else if (msg.t === 'in' && slot) {
      slot.lastSeen = performance.now();
      if (!slot.connected) {
        slot.connected = true;
        slot.transport = backend.mode === 'lan' ? 'lan' : 'relay';
        emitStatus();
      }
      if (isNewerSeq(msg.seq, slot.lastSeq)) {
        slot.lastSeq = msg.seq;
        applyMask(slot, msg.m | 0);
      }
    } else if (msg.t === 'rtt' && slot && Number.isFinite(msg.ms)) {
      slot.rttMs = Math.round(msg.ms);
      emitStatus();
    } else if (msg.t === 'ping' && slot) {
      slot.lastSeen = performance.now();
      wsSend({ t: 'pong', to: p, ts: msg.ts });
    } else if (msg.t === 'offer' && slot && msg.sdp) {
      setupRtcForOffer(slot, msg.sdp);
    } else if (msg.t === 'ice' && slot && msg.c && slot.pc) {
      slot.pc.addIceCandidate(msg.c).catch(() => {});
    }
  };

  const connectWs = () => {
    if (!running || !backend.available) return;
    if (ws) { try { ws.close(); } catch {} ws = null; }
    const url = `${wsOrigin()}/api/pad/room/${encodeURIComponent(room)}?role=host`;
    const sock = new WebSocket(url);
    ws = sock;
    sock.onopen = () => { if (ws === sock) emitStatus(); };
    sock.onmessage = (ev) => { if (ws === sock && typeof ev.data === 'string') handleWsMessage(ev.data); };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      for (const p of [1, 2]) {
        if (slots[p].transport !== 'p2p') resetSlot(slots[p]);
      }
      emitStatus();
      if (running) {
        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(connectWs, 1500);
      }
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
    resetSlot(slots[1]);
    resetSlot(slots[2]);
    emitStatus();
  };

  const disconnectPlayer = (p) => {
    const slot = slots[p];
    if (!slot) return;
    wsSend({ t: 'kick', to: p });
    resetSlot(slot);
    emitStatus();
  };

  const newRoom = () => {
    room = randomRoomCode(6);
    resetSlot(slots[1]);
    resetSlot(slots[2]);
    if (running) connectWs();
    emitStatus();
    return room;
  };

  const padUrl = (player) => {
    const base = new URL('./pad.html', `${backend.baseOrigin}${location.pathname}`);
    base.hash = `room=${room}&p=${player}`;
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
    get room() { return room; },
    get running() { return running; },
    get connectedCount() { return (slots[1].connected ? 1 : 0) + (slots[2].connected ? 1 : 0); },
    releaseAll() { applyMask(slots[1], 0); applyMask(slots[2], 0); },
  };
}

// ============================================================================ PHONE CLIENT
/**
 * Phone-side controller client (used by pad.html).
 * Connects over WebSocket immediately for instant response, and on Cloudflare upgrades to a
 * direct local-Wi-Fi WebRTC UDP DataChannel (~1-5 ms) while keeping WS as automatic fallback.
 */
export function createPadClient({ room, player = 1, onState = null } = {}) {
  let code = cleanRoomCode(room);
  let slot = player === 2 ? 2 : 1;
  let mask = 0;
  let seq = 0;
  let ws = null;
  let pc = null;
  let dc = null;
  let backendMode = null;
  let state = 'connecting'; // 'connecting' | 'p2p' | 'lan' | 'relay' | 'disconnected' | 'kicked' | 'error'
  let errorText = '';
  let rttMs = null;
  let closed = false;
  let pingTimer = 0;
  let keepaliveTimer = 0;
  let resendTimer = 0;
  let reconnectTimer = 0;
  let pendingPing = new Map();
  let pingId = 0;

  const emit = () => {
    if (onState) onState({ room: code, player: slot, state, rttMs, error: errorText });
  };

  const clearTimers = () => {
    clearInterval(pingTimer);
    clearInterval(keepaliveTimer);
    clearTimeout(resendTimer);
    clearTimeout(reconnectTimer);
  };

  const closeRtc = () => {
    if (dc) { try { dc.close(); } catch {} dc = null; }
    if (pc) { try { pc.close(); } catch {} pc = null; }
  };

  const sendCurrent = (increment = true) => {
    if (increment) seq = (seq + 1) & 0xffff;
    if (dc && dc.readyState === 'open') {
      try { dc.send(encodeInputPacket(seq, mask)); return; } catch {}
    }
    if (ws && ws.readyState === WebSocket.OPEN) {
      try { ws.send(JSON.stringify({ t: 'in', seq, m: mask })); } catch {}
    }
  };

  const setMask = (nextMask) => {
    nextMask &= 0x3ff;
    if (nextMask === mask) return;
    mask = nextMask;
    sendCurrent(true);
    // Over unordered UDP, send one quick duplicate 28 ms later so a single lost Wi-Fi frame never sticks.
    if (dc && dc.readyState === 'open') {
      clearTimeout(resendTimer);
      resendTimer = setTimeout(() => {
        if (dc && dc.readyState === 'open') sendCurrent(false);
      }, 28);
    }
  };

  const pulsePause = () => {
    setMask(mask | PAD_BIT.PAUSE);
    setTimeout(() => setMask(mask & ~PAD_BIT.PAUSE), 80);
  };

  const startP2pUpgrade = async () => {
    if (backendMode === 'lan' || typeof RTCPeerConnection !== 'function') return;
    closeRtc();
    const conn = new RTCPeerConnection(RTC_CONFIG);
    pc = conn;
    const chan = conn.createDataChannel('pad', { ordered: false, maxRetransmits: 0 });
    chan.binaryType = 'arraybuffer';
    dc = chan;

    conn.onicecandidate = (ev) => {
      if (ev.candidate && ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: 'ice', c: ev.candidate }));
      }
    };
    chan.onopen = () => {
      if (dc !== chan || closed) return;
      state = 'p2p';
      sendCurrent(true);
      emit();
      // Close signaling WebSocket after a brief grace period so Cloudflare DO usage drops to 0.
      setTimeout(() => {
        if (dc === chan && chan.readyState === 'open' && ws) {
          const old = ws;
          ws = null;
          try { old.close(1000, 'upgraded-p2p'); } catch {}
        }
      }, 400);
    };
    chan.onmessage = (ev) => {
      const pkt = decodePacket(ev.data);
      if (pkt && pkt.type === 'pong') {
        const sent = pendingPing.get(pkt.stamp);
        if (sent !== undefined) {
          pendingPing.delete(pkt.stamp);
          rttMs = Math.max(1, Math.round(performance.now() - sent));
          try { chan.send(encodePingPacket(4, rttMs)); } catch {}
          emit();
        }
      }
    };
    chan.onclose = () => {
      if (dc !== chan) return;
      dc = null;
      if (!closed && (!ws || ws.readyState !== WebSocket.OPEN)) {
        state = 'disconnected';
        emit();
        reconnectTimer = setTimeout(connect, 1500);
      }
    };
    try {
      const offer = await conn.createOffer();
      await conn.setLocalDescription(offer);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ t: 'offer', sdp: conn.localDescription }));
      }
    } catch {
      closeRtc();
    }
  };

  const startLoops = () => {
    clearInterval(pingTimer);
    clearInterval(keepaliveTimer);
    pingTimer = setInterval(() => {
      const id = (++pingId) >>> 0;
      const now = performance.now();
      pendingPing.set(id, now);
      if (pendingPing.size > 8) pendingPing.delete(pendingPing.keys().next().value);
      if (dc && dc.readyState === 'open') {
        try { dc.send(encodePingPacket(2, id)); } catch {}
      } else if (ws && ws.readyState === WebSocket.OPEN) {
        try { ws.send(JSON.stringify({ t: 'ping', ts: id })); } catch {}
      }
    }, 2000);
    keepaliveTimer = setInterval(() => {
      if (dc && dc.readyState === 'open') sendCurrent(false);
      else if (ws && ws.readyState === WebSocket.OPEN) sendCurrent(false);
    }, 1500);
  };

  const connect = async () => {
    if (closed) return;
    clearTimers();
    closeRtc();
    if (ws) { try { ws.close(); } catch {} ws = null; }
    if (!code) { state = 'error'; errorText = 'Missing room code'; emit(); return; }
    state = 'connecting';
    errorText = '';
    emit();

    const info = await probePadBackend();
    if (!info.available) {
      state = 'error';
      errorText = 'Controller server not available on this host.';
      emit();
      return;
    }
    backendMode = info.mode;

    const url = `${wsOrigin()}/api/pad/room/${encodeURIComponent(code)}?role=pad&player=${slot}`;
    const sock = new WebSocket(url);
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      state = backendMode === 'lan' ? 'lan' : 'relay';
      emit();
      sendCurrent(true);
      startLoops();
      if (backendMode !== 'lan') startP2pUpgrade();
    };
    sock.onmessage = (ev) => {
      if (ws !== sock || typeof ev.data !== 'string') return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.t === 'pong') {
        const sent = pendingPing.get(msg.ts);
        if (sent !== undefined) {
          pendingPing.delete(msg.ts);
          rttMs = Math.max(1, Math.round(performance.now() - sent));
          if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'rtt', ms: rttMs }));
          emit();
        }
      } else if (msg.t === 'answer' && pc && msg.sdp) {
        pc.setRemoteDescription(msg.sdp).catch(() => {});
      } else if (msg.t === 'ice' && pc && msg.c) {
        pc.addIceCandidate(msg.c).catch(() => {});
      } else if (msg.t === 'kick') {
        closed = true;
        clearTimers();
        closeRtc();
        state = 'kicked';
        emit();
      } else if (msg.t === 'host-gone') {
        state = 'disconnected';
        emit();
      }
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      if (dc && dc.readyState === 'open') return; // intentionally closed after P2P upgrade
      if (!closed) {
        state = 'disconnected';
        emit();
        reconnectTimer = setTimeout(connect, 1800);
      }
    };
    sock.onerror = () => {};
  };

  const switchPlayer = (nextPlayer) => {
    const target = nextPlayer === 2 ? 2 : 1;
    if (target === slot) return;
    setMask(0);
    slot = target;
    closed = false;
    connect();
  };

  const disconnect = () => {
    setMask(0);
    closed = true;
    clearTimers();
    closeRtc();
    if (ws) { try { ws.close(1000, 'bye'); } catch {} ws = null; }
    state = 'disconnected';
    emit();
  };

  window.addEventListener('pagehide', disconnect);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') setMask(0);
  });

  connect();
  return {
    setMask,
    pulsePause,
    switchPlayer,
    reconnect() { closed = false; connect(); },
    disconnect,
    get player() { return slot; },
    get room() { return code; },
  };
}
