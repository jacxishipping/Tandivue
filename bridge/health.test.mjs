import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGateway } from './server.mjs';

const key = 'h'.repeat(64);

test('gateway exposes health, ready, and metrics endpoints', async (t) => {
  const gateway = await createGateway({ HOST_TOKEN: key, METRICS_TOKEN: 'm'.repeat(32) });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${gateway.server.address().port}`;
  const health = await fetch(`${base}/health`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.status, 'ok');
  assert.equal(healthBody.role, 'local');
  const ready = await fetch(`${base}/ready`);
  assert.equal(ready.status, 200);
  assert.equal((await ready.json()).ready, true);
  const denied = await fetch(`${base}/metrics`);
  assert.equal(denied.status, 403);
  const metrics = await fetch(`${base}/metrics`, { headers: { Authorization: `Bearer ${'m'.repeat(32)}` } });
  assert.equal(metrics.status, 200);
  const metricsBody = await metrics.json();
  assert.equal(metricsBody.streamPeers, 0);
  assert.equal(metricsBody.agentsConnected, 0);
});

test('metrics are closed unless a token or the explicit public flag is configured', async (t) => {
  const gateway = await createGateway({ HOST_TOKEN: key });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${gateway.server.address().port}`;
  assert.equal((await fetch(`${base}/metrics`)).status, 403);
});

test('metrics can be exposed explicitly for local development', async (t) => {
  const gateway = await createGateway({ HOST_TOKEN: key, METRICS_PUBLIC: '1' });
  await new Promise((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${gateway.server.address().port}`;
  const metrics = await fetch(`${base}/metrics`);
  assert.equal(metrics.status, 200);
  assert.equal((await metrics.json()).streamPeers, 0);
});
