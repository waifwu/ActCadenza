// Cloudflare Worker + SQLite Durable Object (PadRoom) for MELTY BLOOD Act Cadenza Ver.B
// 2-Player QR Phone Controllers.
//
// Static game assets are served directly at Cloudflare's edge (0 Worker invocations).
// Only /api/pad/* runs here:
//   GET /api/pad/info               -> { ok: true, mode: "cloudflare" }
//   WS  /api/pad/room/CODE?v=2&role=host&key=KEY
//   WS  /api/pad/room/CODE?v=2&role=pad&player=1|2&id=PADID&auto=0|1
//                                   -> PadRoom Durable Object (WebSocket Hibernation)
//
// The room only introduces a phone and the game page to each other (lib/remote-pad.js has the
// whole protocol). They exchange a WebRTC offer, an answer and their addresses through it, the
// phone leaves as soon as its direct data channel is open, and all input goes over that channel.
// There is no relay: no input, ping or timing message is passed on here, so a room hears
// nothing during a game and sleeps (a room that hears nothing for 10 s is not billed).
//
// Who may come in (checked here, before any room is touched):
//   - only pages of this site: the Origin of the upgrade must be this host. That stops other
//     sites' pages; a script can send any Origin, so it is not a lock.
//   - the room code is not chosen freely: it is derived from a secret key the game page made
//     (roomCodeForKey). Only a socket that shows the key can be the room's host, so a phone, or
//     anyone who has only seen the code, cannot take the game page's place.
//   - codes have one shape (12 characters of the pad alphabet).
// Inside a room: one host socket and one pad socket per player, a cap on sockets, small
// messages of the few known kinds only, and a budget of messages per pad socket.
//
// The room's rules (serve.mjs keeps the same rules for the LAN, where it also relays input):
//   - a newcomer takes the place and the one that held it is told { t: 'replaced' } before its
//     socket closes, so it does not come back by itself. A pad that is coming back by itself
//     (auto=1) never takes the place from another phone (another id): it is the one told
//     'replaced'.
//   - a pad is told { t: 'host', on } when it joins and whenever the game page comes or goes.
//     With no game page a pad sends nothing.
// Everything a socket needs to be known by is in its attachment: the object keeps no fields,
// because it is rebuilt after every hibernation.

import { DurableObject } from 'cloudflare:workers';

const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_RE = /^[2-9A-HJ-NP-Z]{12}$/;
const KEY_RE = /^[2-9A-HJ-NP-Z]{20}$/;
const PAD_ID_RE = /^[A-Za-z0-9]{6,16}$/;
const OLD_CODE_RE = /^[A-Za-z0-9]{4,12}$/;

/** The room code that belongs to a host key (the same in lib/remote-pad.js and serve.mjs). */
async function roomCodeForKey(key) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`mbac-pad:${key}`)));
  let out = '';
  for (let i = 0; i < 12; i++) out += ALPHABET[d[i] & 31];
  return out;
}

const refuse = (status, text) => new Response(text, { status, headers: { 'cache-control': 'no-store' } });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/pad/info') {
      return Response.json({ ok: true, mode: 'cloudflare' }, {
        headers: { 'cache-control': 'no-store' },
      });
    }
    const m = /^\/api\/pad\/room\/([^/]+)$/.exec(url.pathname);
    if (m) {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return refuse(426, 'Expected Upgrade: websocket');
      }
      // this site's own pages only
      let from = '';
      try { from = new URL(request.headers.get('Origin') || '').host; } catch { from = ''; }
      if (!from || from !== url.host) return refuse(403, 'Not from this site');

      const q = url.searchParams;
      if (q.get('v') !== '2') {
        // A page loaded before this version (a tab or a phone left open over the update). It
        // would ask again every second or two for as long as it is refused, so it is let into
        // a room of its own where nothing happens: an old pad is told to stop, an old game
        // page is simply left there.
        if (!OLD_CODE_RE.test(m[1])) return refuse(404, 'No such room');
        return env.PAD_ROOMS.getByName(`old:${m[1].toUpperCase()}`).fetch(request);
      }
      const code = m[1];
      if (!CODE_RE.test(code)) return refuse(404, 'No such room');
      if (q.get('role') === 'host') {
        const key = q.get('key') || '';
        if (!KEY_RE.test(key) || (await roomCodeForKey(key)) !== code) return refuse(403, 'Not the host of this room');
      } else if (!PAD_ID_RE.test(q.get('id') || '')) {
        return refuse(400, 'Bad pad id');
      }
      return env.PAD_ROOMS.getByName(code).fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

const OPEN = 1; // WebSocket.readyState
const MAX_SOCKETS = 12;        // per room: a host, two pads, and those just replaced
const MAX_MESSAGE = 8192;      // an offer or an answer is about 1 KiB
const PAD_BUDGET = 80;         // messages per pad socket for each time a game page arrives
const FROM_PAD = new Set(['offer', 'ice']);
const FROM_HOST = new Set(['answer', 'ice', 'kick', 'replaced']);

export class PadRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }

  async fetch(request) {
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return refuse(426, 'Expected Upgrade: websocket');
    }
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return refuse(429, 'Room is full');
    const url = new URL(request.url);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'pad';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    if (url.searchParams.get('v') !== '2') {
      // a page from before this version (see the Worker above)
      this.ctx.acceptWebSocket(server, ['away']);
      server.serializeAttachment({ role: 'away' });
      if (role === 'pad') {
        this._safeSend(server, { t: 'kick' });
        try { server.close(4002, 'old page'); } catch {}
      }
      return new Response(null, { status: 101, webSocket: client });
    }

    const player = url.searchParams.get('player') === '2' ? 2 : 1;
    const id = role === 'pad' ? (url.searchParams.get('id') || '') : '';
    const auto = url.searchParams.get('auto') === '1';
    const tag = role === 'host' ? 'host' : `p${player}`;
    const held = this._open(tag);

    // A pad coming back by itself while another phone holds the player: it is the one sent away.
    // Its socket is accepted (a refused upgrade would only look like a lost connection, which
    // it would retry), under a tag of its own so nothing meant for the holder reaches it.
    if (role === 'pad' && auto && held.some((s) => { const a = this._meta(s); return a.id && a.id !== id; })) {
      this.ctx.acceptWebSocket(server, ['away']);
      server.serializeAttachment({ role: 'away' });
      this._safeSend(server, { t: 'replaced' });
      try { server.close(4001, 'taken'); } catch {}
      return new Response(null, { status: 101, webSocket: client });
    }

    // The newcomer takes the place; whoever held it is told, and is no longer anybody here.
    for (const prev of held) this._sendAway(prev, { t: 'replaced' }, 1000, 'replaced');

    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment({ role, player, id, auto, n: 0 });

    if (role === 'host') {
      for (const p of [1, 2]) {
        for (const pad of this._open(`p${p}`)) {
          const a = this._meta(pad);
          this._safeSend(server, { t: 'join', p, id: a.id || '', auto: a.auto === true });
          // a new introduction may begin: the pad's message budget starts again
          pad.serializeAttachment({ ...a, n: 0 });
          this._safeSend(pad, { t: 'host', on: true });
        }
      }
    } else {
      const hosts = this._open('host');
      this._safeSend(server, { t: 'host', on: hosts.length > 0 });
      for (const host of hosts) this._safeSend(host, { t: 'join', p: player, id, auto });
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const meta = this._meta(ws);
    if (meta.role !== 'pad' && meta.role !== 'host') return;
    if (meta.role === 'pad') {
      // a pad has little to say: an offer and a few addresses. One that goes on is shut out.
      const n = (meta.n | 0) + 1;
      if (n > PAD_BUDGET) { this._sendAway(ws, null, 1008, 'too many messages'); this._notifyLeave(ws, meta); return; }
      ws.serializeAttachment({ ...meta, n });
    }
    if (typeof message !== 'string' || message.length > MAX_MESSAGE) return;
    let msg;
    try { msg = JSON.parse(message); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;
    if (meta.role === 'pad') {
      if (!FROM_PAD.has(msg.t)) return;
      const p = meta.player === 2 ? 2 : 1;
      const out = JSON.stringify({ ...msg, p });
      for (const host of this._open('host')) {
        this._safeSend(host, out);
      }
    } else {
      if (!FROM_HOST.has(msg.t)) return;
      const to = msg.to === 2 ? 2 : 1;
      for (const pad of this._open(`p${to}`)) {
        this._safeSend(pad, message);
      }
    }
  }

  async webSocketClose(ws, code, reason) {
    this._notifyLeave(ws, this._meta(ws));
    try { ws.close(code, reason); } catch {}
  }

  async webSocketError(ws) {
    this._notifyLeave(ws, this._meta(ws));
    try { ws.close(1011, 'error'); } catch {}
  }

  /** `meta`: what the socket was (its attachment may already say 'away'). */
  _notifyLeave(ws, meta) {
    if (meta.role === 'pad') {
      const p = meta.player === 2 ? 2 : 1;
      // Only notify if no replacement socket already took over this slot.
      if (!this._open(`p${p}`).some((s) => s !== ws)) {
        for (const host of this._open('host')) {
          this._safeSend(host, { t: 'leave', p });
        }
      }
    } else if (meta.role === 'host') {
      if (!this._open('host').some((s) => s !== ws)) {
        for (const p of [1, 2]) {
          for (const pad of this._open(`p${p}`)) {
            this._safeSend(pad, { t: 'host', on: false });
          }
        }
      }
    }
  }

  /** The socket is nobody here any more: told why (if there is something to tell), then closed. */
  _sendAway(ws, msg, code, reason) {
    ws.serializeAttachment({ role: 'away' });
    if (msg) this._safeSend(ws, msg);
    try { ws.close(code, reason); } catch {}
  }

  /** The sockets under a tag that are still someone here: open, and not sent away. */
  _open(tag) {
    return this.ctx.getWebSockets(tag).filter((s) => s.readyState === OPEN && this._meta(s).role !== 'away');
  }

  _meta(ws) {
    try { return ws.deserializeAttachment() || {}; } catch { return {}; }
  }

  _safeSend(ws, data) {
    try { ws.send(typeof data === 'string' ? data : JSON.stringify(data)); } catch {}
  }
}
