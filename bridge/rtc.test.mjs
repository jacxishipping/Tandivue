import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {EventEmitter} from 'node:events';
import {createGateway} from './server.mjs';
import {buildIceServers, RTC_PROTOCOL} from './rtc-signaling.mjs';

class FakeWSS { close() {} }

function createRtcDoubles() {
  const peers = [];
  class Peer extends EventEmitter {
    readyState = 1;
    sent = [];
    closedWith = null;
    send(v) { this.sent.push(JSON.parse(v)); }
    close(code, reason) {
      if (this.readyState !== 3) {
        this.readyState = 3;
        this.closedWith = { code, reason };
        this.emit('close', code);
      }
    }
  }
  class WSS extends FakeWSS {
    handleUpgrade(req, socket, head, cb) {
      const p = new Peer();
      peers.push(p);
      cb(p);
    }
  }
  return {
    ws: { WebSocketServer: WSS, WebSocket: Peer },
    connectRtc(gateway, session, { origin = 'http://localhost:3000', admissionToken = '', name = '' } = {}) {
      const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
      const protocols = [RTC_PROTOCOL, `bearer.${token}`];
      if (admissionToken) protocols.push(`admit.${admissionToken}`);
      let denied = false;
      const qs = name ? `?name=${encodeURIComponent(name)}` : '';
      gateway.server.emit(
        'upgrade',
        {
          url: `/rtc/${session.id}${qs}`,
          headers: { origin, 'sec-websocket-protocol': protocols.join(', ') }
        },
        { write() {}, destroy() { denied = true; } },
        Buffer.alloc(0)
      );
      return denied ? null : peers.at(-1);
    }
  };
}

const key = 'e'.repeat(64);

test('buildIceServers mints HMAC-SHA1 ephemeral TURN credentials', () => {
  const nowMs = 1_700_000_000_000;
  const servers = buildIceServers({
    STUN_URL: 'stun:stun.example.com:3478',
    TURN_URL: 'turn:turn.example.com:3478?transport=udp,turns:turn.example.com:5349?transport=tcp',
    TURN_SHARED_SECRET: 'super-secret-turn-key',
    TURN_TTL_SEC: '1800'
  }, nowMs);
  assert.equal(servers.length, 2);
  assert.deepEqual(servers[0].urls, ['stun:stun.example.com:3478']);
  assert.deepEqual(servers[1].urls, ['turn:turn.example.com:3478?transport=udp', 'turns:turn.example.com:5349?transport=tcp']);
  const [expiryStr] = servers[1].username.split(':');
  assert.equal(Number(expiryStr), Math.floor(nowMs / 1000) + 1800);
  const expected = createHmac('sha1', 'super-secret-turn-key').update(servers[1].username).digest('base64');
  assert.equal(servers[1].credential, expected);
});

test('RTC signaling relays SDP/ICE between peers, enforces waiting room, and tears down on kick/end', async t => {
  const doubles = createRtcDoubles();
  const gateway = await createGateway(
    { HOST_TOKEN: key, TURN_URL: 'turn:t.example:3478', TURN_SHARED_SECRET: 'secret123' },
    { ws: doubles.ws, sdk: { createClient: () => ({ capabilities: async () => ({}) }) } }
  );
  await new Promise(resolve => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${gateway.server.address().port}`;
  const host = async body => {
    const r = await fetch(base + '/host', {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    return { status: r.status, data: await r.json() };
  };

  const session = (await host({ action: 'start', waitingRoom: true })).data;
  const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');

  // Unapproved guest blocked on /rtc/ice and /rtc/<id>
  assert.equal((await fetch(base + '/rtc/ice', { headers: { Authorization: `Bearer ${token}` } })).status, 403);
  assert.equal(doubles.connectRtc(gateway, session), null);
  assert.equal(doubles.connectRtc(gateway, session, { origin: 'https://evil.example', admissionToken: session.hostAdmissionToken }), null);

  // Admitted host preview fetches ICE config & joins RTC room
  const iceRes = await fetch(base + '/rtc/ice', {
    headers: { Authorization: `Bearer ${token}`, 'X-Admission-Token': session.hostAdmissionToken }
  });
  assert.equal(iceRes.status, 200);
  const iceData = await iceRes.json();
  assert.equal(iceData.maxParticipants, 6);
  assert.ok(iceData.iceServers.some(s => s.username && s.credential));

  const hostPeer = doubles.connectRtc(gateway, session, { admissionToken: session.hostAdmissionToken });
  assert.ok(hostPeer);
  assert.equal(hostPeer.sent[0].type, 'welcome');
  const hostRtcId = hostPeer.sent[0].selfId;

  // Admit a guest via lobby
  const joined = await (await fetch(base + '/lobby/join', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Eve' })
  })).json();
  await host({ action: 'admit', guestId: joined.guestId });
  const admitted = await (await fetch(`${base}/lobby/status?guestId=${joined.guestId}`, {
    headers: { Authorization: `Bearer ${token}` }
  })).json();

  const guestPeer = doubles.connectRtc(gateway, session, { admissionToken: admitted.admissionToken });
  assert.ok(guestPeer);
  const guestWelcome = guestPeer.sent[0];
  assert.equal(guestWelcome.type, 'welcome');
  assert.equal(guestWelcome.peers.length, 1);
  assert.equal(guestWelcome.peers[0].id, hostRtcId);
  assert.equal(hostPeer.sent[1].type, 'peer-joined');
  assert.equal(hostPeer.sent[1].peer.name, 'Eve');

  // Targeted SDP offer relay
  guestPeer.emit('message', Buffer.from(JSON.stringify({
    type: 'signal',
    to: hostRtcId,
    description: { type: 'offer', sdp: 'v=0\r\n' }
  })), false);
  const relayed = hostPeer.sent.at(-1);
  assert.equal(relayed.type, 'signal');
  assert.equal(relayed.from, guestWelcome.selfId);
  assert.equal(relayed.description.type, 'offer');

  // State broadcast (system audio + mic mute)
  guestPeer.emit('message', Buffer.from(JSON.stringify({
    type: 'state',
    micMuted: true,
    systemAudio: true
  })), false);
  const stateEvt = hostPeer.sent.at(-1);
  assert.equal(stateEvt.type, 'peer-state');
  assert.equal(stateEvt.peer.micMuted, true);
  assert.equal(stateEvt.peer.systemAudio, true);

  // Kicking Eve closes her RTC socket with 4006 and notifies hostPeer
  await host({ action: 'kick', guestId: joined.guestId });
  assert.equal(guestPeer.closedWith?.code, 4006);
  assert.equal(hostPeer.sent.at(-1).type, 'peer-left');

  // Ending session closes remaining RTC sockets with 4004
  await host({ action: 'end' });
  assert.equal(hostPeer.closedWith?.code, 4004);
});
