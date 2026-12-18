import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from './server.mjs';
import { AGENT_PATH } from './agent-wire.mjs';
import { createPairingCode } from './pairing.mjs';

const key = 'c'.repeat(64);
const serviceKey = 's'.repeat(48);
const agentSecret = 'a'.repeat(48);
const tenantId = 'tenant-demo';

async function connectAgent(port, { token = key, secret = agentSecret, tenant = tenantId } = {}) {
  const { WebSocket } = await import('ws');
  const headers = secret ? { 'X-Agent-Registration-Secret': secret } : {};
  const agent = new WebSocket(`ws://127.0.0.1:${port}${AGENT_PATH}`, ['nsl1', `bearer.${token}`], { headers });
  await new Promise((resolve, reject) => {
    agent.once('open', resolve);
    agent.once('error', reject);
  });
  return agent;
}

test('pairing is single-use when redeemed', async (t) => {
  const { WebSocketServer, WebSocket } = await import('ws');
  const gateway = await createGateway({
    GATEWAY_ROLE: 'edge',
    WEB_ORIGIN: 'https://tandivue.example',
    PUBLIC_BRIDGE_URL: 'https://streaming.example',
    PAIRING_SERVICE_KEY: serviceKey,
  }, { ws: { WebSocketServer, WebSocket } });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const port = gateway.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const agent = await connectAgent(port, { secret: '', tenant: '' });
  const pairing = createPairingCode();
  agent.send(JSON.stringify({ op: 'register', pairingCode: pairing.display }));
  const first = await fetch(`${base}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://tandivue.example', 'X-Pairing-Service-Key': serviceKey },
    body: JSON.stringify({ code: pairing.display }),
  });
  assert.equal(first.status, 200);
  const second = await fetch(`${base}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://tandivue.example', 'X-Pairing-Service-Key': serviceKey },
    body: JSON.stringify({ code: pairing.display }),
  });
  assert.equal(second.status, 404);
  agent.close();
});

test('edge rejects agents without registration secret when configured', async (t) => {
  const { WebSocketServer, WebSocket } = await import('ws');
  const gateway = await createGateway({
    GATEWAY_ROLE: 'edge',
    WEB_ORIGIN: 'https://tandivue.example',
    PUBLIC_BRIDGE_URL: 'https://streaming.example',
    AGENT_REGISTRATION_SECRET: agentSecret,
    GATEWAY_TENANT_ID: tenantId,
  }, { ws: { WebSocketServer, WebSocket } });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const port = gateway.server.address().port;
  const { WebSocket: Ws } = await import('ws');
  const bad = new Ws(`ws://127.0.0.1:${port}${AGENT_PATH}`, ['nsl1', `bearer.${key}`]);
  await new Promise((resolve) => {
    bad.once('error', resolve);
    bad.once('close', resolve);
  });
  const agent = await connectAgent(port);
  agent.send(JSON.stringify({ op: 'register', pairingCode: createPairingCode().display, tenantId }));
  agent.close();
});

test('pairing requires service key when PAIRING_SERVICE_KEY is set', async (t) => {
  const { WebSocketServer, WebSocket } = await import('ws');
  const gateway = await createGateway({
    GATEWAY_ROLE: 'edge',
    WEB_ORIGIN: 'https://tandivue.example',
    PUBLIC_BRIDGE_URL: 'https://streaming.example',
    PAIRING_SERVICE_KEY: serviceKey,
  }, { ws: { WebSocketServer, WebSocket } });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const port = gateway.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const denied = await fetch(`${base}/pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://tandivue.example' },
    body: JSON.stringify({ code: 'ABCD1234' }),
  });
  assert.equal(denied.status, 403);
  const agent = await connectAgent(port, { secret: '', tenant: '' });
  const pairing = createPairingCode();
  agent.send(JSON.stringify({ op: 'register', pairingCode: pairing.display }));
  const ok = await fetch(`${base}/pair`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Pairing-Service-Key': serviceKey,
    },
    body: JSON.stringify({ code: pairing.display }),
  });
  assert.equal(ok.status, 200);
  agent.close();
});

test('edge operator and pairing APIs reject Origin-only callers when no service key is configured', async (t) => {
  const { WebSocketServer, WebSocket } = await import('ws');
  const gateway = await createGateway({
    GATEWAY_ROLE: 'edge',
    WEB_ORIGIN: 'https://tandivue.example',
    PUBLIC_BRIDGE_URL: 'https://streaming.example',
  }, { ws: { WebSocketServer, WebSocket } });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${gateway.server.address().port}`;
  const headers = { 'Content-Type': 'application/json', Origin: 'https://tandivue.example' };
  assert.equal((await fetch(`${base}/pair`, { method: 'POST', headers, body: JSON.stringify({ code: 'ABCD1234' }) })).status, 403);
  assert.equal((await fetch(`${base}/history/sessions`, { headers })).status, 403);
  assert.equal((await fetch(`${base}/recordings`, { headers })).status, 403);
});
