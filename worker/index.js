// Cloudflare Worker + SQLite Durable Object (PadRoom) for MELTY BLOOD Act Cadenza Ver.B
// 2-Player QR Phone Controllers.
//
// Static game assets are served directly at Cloudflare's edge (0 Worker invocations).
// Only /api/pad/* runs here:
//   GET /api/pad/info               -> { ok: true, mode: "cloudflare" }
//   WS  /api/pad/room/:code?role=host|pad&player=1|2 -> PadRoom Durable Object (WebSocket Hibernation)
//
// Once desktop + phone complete the ~1 s WebRTC handshake through PadRoom, controller traffic
// moves directly peer-to-peer over the local Wi-Fi router (UDP, ~1-5 ms) and the phone closes
// its signaling WebSocket. If a Wi-Fi blocks P2P, PadRoom keeps relaying inputs seamlessly.

import { DurableObject } from 'cloudflare:workers';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/pad/info') {
      return Response.json({ ok: true, mode: 'cloudflare' }, {
        headers: { 'cache-control': 'no-store' },
      });
    }
    const m = /^\/api\/pad\/room\/([A-Za-z0-9]{4,12})$/.exec(url.pathname);
    if (m) {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return new Response('Expected Upgrade: websocket', { status: 426 });
      }
      const code = m[1].toUpperCase();
      const stub = env.PAD_ROOMS.getByName(code);
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};

export class PadRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
  }

  async fetch(request) {
    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }
    const url = new URL(request.url);
    const role = url.searchParams.get('role') === 'host' ? 'host' : 'pad';
    const player = url.searchParams.get('player') === '2' ? 2 : 1;
    const tag = role === 'host' ? 'host' : `p${player}`;

    // Replace any stale socket occupying this exact slot.
    for (const prev of this.ctx.getWebSockets(tag)) {
      try { prev.close(1000, 'replaced'); } catch {}
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment({ role, player });

    if (role === 'host') {
      for (const p of [1, 2]) {
        if (this.ctx.getWebSockets(`p${p}`).length) {
          this._safeSend(server, { t: 'join', p });
        }
      }
    } else {
      for (const host of this.ctx.getWebSockets('host')) {
        this._safeSend(host, { t: 'join', p: player });
      }
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > 65536) return;
    let msg;
    try { msg = JSON.parse(message); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;
    const meta = ws.deserializeAttachment() || {};
    if (meta.role === 'pad') {
      const p = meta.player === 2 ? 2 : 1;
      const out = JSON.stringify({ ...msg, p });
      for (const host of this.ctx.getWebSockets('host')) {
        this._safeSend(host, out);
      }
    } else if (meta.role === 'host') {
      const to = msg.to === 2 ? 2 : 1;
      for (const pad of this.ctx.getWebSockets(`p${to}`)) {
        this._safeSend(pad, message);
      }
    }
  }

  async webSocketClose(ws, code, reason) {
    this._notifyLeave(ws);
    try { ws.close(code, reason); } catch {}
  }

  async webSocketError(ws) {
    this._notifyLeave(ws);
    try { ws.close(1011, 'error'); } catch {}
  }

  _notifyLeave(ws) {
    const meta = ws.deserializeAttachment() || {};
    if (meta.role === 'pad') {
      const p = meta.player === 2 ? 2 : 1;
      // Only notify if no replacement socket already took over this slot.
      const remaining = this.ctx.getWebSockets(`p${p}`).filter((s) => s !== ws);
      if (!remaining.length) {
        for (const host of this.ctx.getWebSockets('host')) {
          this._safeSend(host, { t: 'leave', p });
        }
      }
    } else if (meta.role === 'host') {
      const remaining = this.ctx.getWebSockets('host').filter((s) => s !== ws);
      if (!remaining.length) {
        for (const p of [1, 2]) {
          for (const pad of this.ctx.getWebSockets(`p${p}`)) {
            this._safeSend(pad, { t: 'host-gone' });
          }
        }
      }
    }
  }

  _safeSend(ws, data) {
    try { ws.send(typeof data === 'string' ? data : JSON.stringify(data)); } catch {}
  }
}
