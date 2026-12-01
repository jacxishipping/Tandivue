import {createHmac, randomBytes, randomUUID} from 'node:crypto';

export const RTC_PROTOCOL = 'tandivue-rtc1';
export const MAX_RTC_PEERS = 6;

export function buildIceServers(env = process.env, nowMs = Date.now()) {
  const servers = [];
  const stunRaw = typeof env.STUN_URL === 'string' ? env.STUN_URL.trim() : '';
  if (stunRaw) {
    servers.push({ urls: stunRaw.split(',').map(v => v.trim()).filter(Boolean) });
  } else if (env.DISABLE_DEFAULT_STUN !== '1') {
    servers.push({ urls: ['stun:stun.l.google.com:19302'] });
  }

  const turnRaw = typeof env.TURN_URL === 'string' ? env.TURN_URL.trim() : '';
  const turnSecret = typeof env.TURN_SHARED_SECRET === 'string' ? env.TURN_SHARED_SECRET.trim() : '';
  if (turnRaw && turnSecret) {
    const ttlSec = Math.max(60, Math.min(86400, Number(env.TURN_TTL_SEC || 3600)));
    const expiry = Math.floor(nowMs / 1000) + ttlSec;
    const username = `${expiry}:${randomBytes(6).toString('hex')}`;
    const credential = createHmac('sha1', turnSecret).update(username).digest('base64');
    servers.push({
      urls: turnRaw.split(',').map(v => v.trim()).filter(Boolean),
      username,
      credential,
    });
  }
  return servers;
}

function sanitizeLabel(raw, fallback = 'Participant') {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 32);
  return cleaned || fallback;
}

export function createRtcRoomManager({ maxPeers = MAX_RTC_PEERS } = {}) {
  const peers = new Map();

  function publicPeer(p) {
    return {
      id: p.id,
      name: p.name,
      micMuted: p.micMuted,
      camOn: p.camOn,
      systemAudio: p.systemAudio,
    };
  }

  function safeSend(socket, payload) {
    if (socket?.readyState === 1) {
      socket.send(JSON.stringify(payload));
    }
  }

  function broadcast(payload, excludeId = null) {
    for (const peer of peers.values()) {
      if (peer.id !== excludeId) safeSend(peer.socket, payload);
    }
  }

  function size() {
    return peers.size;
  }

  function canJoin() {
    return peers.size < maxPeers;
  }

  function attach(ws, { guestId = null, name = null, onActivity } = {}) {
    const id = randomUUID();
    const peer = {
      id,
      guestId,
      name: sanitizeLabel(name, 'Guest ' + id.slice(0, 4)),
      micMuted: false,
      camOn: false,
      systemAudio: false,
      socket: ws,
    };
    const existing = [...peers.values()].map(publicPeer);
    peers.set(id, peer);
    onActivity?.();

    safeSend(ws, { type: 'welcome', selfId: id, peers: existing });
    broadcast({ type: 'peer-joined', peer: publicPeer(peer) }, id);

    ws.on('message', (raw, binary) => {
      if (binary) return;
      onActivity?.();
      let msg;
      try {
        msg = JSON.parse(Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'signal') {
        const target = typeof msg.to === 'string' ? peers.get(msg.to) : null;
        if (!target || target.id === id) return;
        const out = { type: 'signal', from: id };
        if (msg.description && typeof msg.description === 'object') {
          if (typeof msg.description.type === 'string' && typeof msg.description.sdp === 'string') {
            out.description = { type: msg.description.type, sdp: msg.description.sdp };
          }
        }
        if (msg.candidate && typeof msg.candidate === 'object') {
          out.candidate = msg.candidate;
        }
        if (out.description || out.candidate) safeSend(target.socket, out);
        return;
      }

      if (msg.type === 'state') {
        let changed = false;
        if (typeof msg.micMuted === 'boolean' && msg.micMuted !== peer.micMuted) {
          peer.micMuted = msg.micMuted;
          changed = true;
        }
        if (typeof msg.camOn === 'boolean' && msg.camOn !== peer.camOn) {
          peer.camOn = msg.camOn;
          changed = true;
        }
        if (typeof msg.systemAudio === 'boolean' && msg.systemAudio !== peer.systemAudio) {
          peer.systemAudio = msg.systemAudio;
          changed = true;
        }
        if (typeof msg.name === 'string') {
          const next = sanitizeLabel(msg.name, peer.name);
          if (next !== peer.name) {
            peer.name = next;
            changed = true;
          }
        }
        if (changed) broadcast({ type: 'peer-state', peer: publicPeer(peer) }, id);
      }
    });

    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (peers.delete(id)) {
        broadcast({ type: 'peer-left', id });
        onActivity?.();
      }
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
    return peer;
  }

  function kickByGuestIds(guestIds) {
    for (const [id, peer] of [...peers]) {
      if (guestIds.has(id) || (peer.guestId && guestIds.has(peer.guestId))) {
        peers.delete(id);
        if (peer.socket?.readyState === 1) peer.socket.close(4006, 'Removed by host');
        broadcast({ type: 'peer-left', id });
      }
    }
  }

  function disconnectAll(code = 4000, reason = 'Session ended') {
    for (const peer of peers.values()) {
      if (peer.socket?.readyState === 1) peer.socket.close(code, reason);
    }
    peers.clear();
  }

  return { size, canJoin, attach, kickByGuestIds, disconnectAll };
}
