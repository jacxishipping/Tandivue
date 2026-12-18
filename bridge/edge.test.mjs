import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createGateway } from './server.mjs';
import { AGENT_PATH } from './agent-wire.mjs';

const key = 'b'.repeat(64);
class FakeWSS { close() {} }

test('edge gateway accepts host commands when agent is connected', async (t) => {
  const { WebSocketServer, WebSocket } = await import('ws');
  const gateway = await createGateway({
    GATEWAY_ROLE: 'edge',
    WEB_ORIGIN: 'https://tandivue.example',
    PUBLIC_BRIDGE_URL: 'https://streaming.example',
    PAIRING_SERVICE_KEY: 'p'.repeat(48),
  }, { ws: { WebSocketServer, WebSocket } });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const port = gateway.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const denied = await fetch(`${base}/host`, { headers: { Authorization: `Bearer ${key}` } });
  assert.equal(denied.status, 403);
  const agentUrl = new URL(`ws://127.0.0.1:${port}${AGENT_PATH}`);
  const agent = new WebSocket(agentUrl, ['nsl1', `bearer.${key}`]);
  await new Promise((resolve, reject) => {
    agent.once('open', resolve);
    agent.once('error', reject);
  });
  const { createPairingCode } = await import('./pairing.mjs');
  const pairing = createPairingCode();
  agent.send(JSON.stringify({ op: 'register', pairingCode: pairing.display }));
  agent.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.op === 'capabilities') agent.send(JSON.stringify({ id: msg.id, data: {} }));
  });
  const start = await fetch(`${base}/host`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Origin: 'https://tandivue.example' },
    body: JSON.stringify({ action: 'start' }),
  });
  assert.equal(start.status, 200);
  const body = await start.json();
  assert.ok(body.link.includes('https://tandivue.example/s/'));
  assert.equal(new URLSearchParams(new URL(body.link).hash.slice(1)).get('endpoint'), 'https://streaming.example');
  const paired = await fetch(`${base}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://tandivue.example', 'X-Pairing-Service-Key': 'p'.repeat(48) },
    body: JSON.stringify({ code: pairing.display }),
  });
  assert.equal(paired.status, 200);
  const creds = await paired.json();
  assert.equal(creds.hostKey, key);
  assert.equal(creds.endpoint, 'https://streaming.example');
  agent.close();
});
