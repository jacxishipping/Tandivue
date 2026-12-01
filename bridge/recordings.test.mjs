import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createGateway} from './server.mjs';
import {createBlobStore} from './blobs.mjs';
import {formatSessionTranscriptVtt} from '../web/lib/ics.mjs';

class FakeWSS { close() {} }

const key = 'f'.repeat(64);
const serviceKey = 'r'.repeat(64);

async function setup(t, env = {}) {
  const blobs = createBlobStore(env);
  const gateway = await createGateway(
    { HOST_TOKEN: key, PAIRING_SERVICE_KEY: serviceKey, ...env },
    { ws: { WebSocketServer: FakeWSS, WebSocket: EventEmitter }, blobs, sdk: { createClient: () => ({ capabilities: async () => ({}) }) } }
  );
  await new Promise(resolve => gateway.server.listen(0, '127.0.0.1', resolve));
  t.after(() => gateway.close());
  const base = `http://127.0.0.1:${gateway.server.address().port}`;
  return { gateway, base, blobs };
}

test('cloud recording appends chunks, exposes consent flag, serves HTTP Range media, and cleans up on delete', async t => {
  const { base, blobs } = await setup(t);
  const opHeaders = { 'X-Pairing-Service-Key': serviceKey };

  // Cannot start cloud recording without active session
  const noSession = await fetch(base + '/recordings', {
    method: 'POST',
    headers: { ...opHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Early' })
  });
  assert.equal(noSession.status, 409);

  // Start session
  const session = await (await fetch(base + '/host', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start' })
  })).json();
  const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');

  // Start cloud recording
  const startRes = await fetch(base + '/recordings', {
    method: 'POST',
    headers: { ...opHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Demo Call', mime: 'video/webm;codecs=vp9,opus' })
  });
  assert.equal(startRes.status, 201);
  const { recording } = await startRes.json();

  // Guests see recording: true via /activity
  const actWhileRec = await (await fetch(base + '/activity', { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(actWhileRec.recording, true);

  // Upload two sequential chunks
  const c1 = Buffer.from('0123456789');
  const c2 = Buffer.from('abcdefghij');
  const u1 = await fetch(`${base}/recordings/${recording.id}/chunks`, { method: 'POST', headers: opHeaders, body: c1 });
  assert.equal(u1.status, 200);
  const u2 = await fetch(`${base}/recordings/${recording.id}/chunks`, { method: 'POST', headers: opHeaders, body: c2 });
  assert.equal(u2.status, 200);
  assert.equal((await u2.json()).totalSize, 20);

  // Complete recording
  const doneRes = await fetch(`${base}/recordings/${recording.id}/complete`, {
    method: 'POST',
    headers: { ...opHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ durationMs: 12000 })
  });
  assert.equal(doneRes.status, 200);
  const doneData = await doneRes.json();
  assert.equal(doneData.recording.status, 'ready');
  assert.equal(doneData.recording.sizeBytes, 20);
  assert.equal(doneData.recording.durationMs, 12000);

  // Consent flag clears
  const actAfter = await (await fetch(base + '/activity', { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(actAfter.recording, false);

  // Unauthenticated viewer cannot fetch archived recording media
  const unauthMedia = await fetch(`${base}/recordings/${recording.id}/media`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(unauthMedia.status, 403);

  // Operator fetches full recording
  const fullMedia = await fetch(`${base}/recordings/${recording.id}/media`, { headers: opHeaders });
  assert.equal(fullMedia.status, 200);
  assert.equal(fullMedia.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(Buffer.from(await fullMedia.arrayBuffer()), Buffer.concat([c1, c2]));

  // Operator fetches partial byte range (206 Partial Content)
  const partialMedia = await fetch(`${base}/recordings/${recording.id}/media`, {
    headers: { ...opHeaders, Range: 'bytes=8-13' }
  });
  assert.equal(partialMedia.status, 206);
  assert.equal(partialMedia.headers.get('content-range'), 'bytes 8-13/20');
  assert.equal(Buffer.from(await partialMedia.arrayBuffer()).toString('utf8'), '89abcd');

  // History detail lists the recording
  const detail = await (await fetch(`${base}/history/sessions/${session.id}`, { headers: opHeaders })).json();
  assert.equal(detail.recordings.length, 1);
  assert.equal(detail.recordings[0].id, recording.id);

  // Deleting recording removes file from disk and DB
  const blobPath = path.join(blobs.root, 'recordings', recording.blobKey);
  await fs.stat(blobPath);
  const delRes = await fetch(`${base}/recordings/${recording.id}`, { method: 'DELETE', headers: opHeaders });
  assert.equal(delRes.status, 200);
  await assert.rejects(() => fs.stat(blobPath), { code: 'ENOENT' });
  assert.equal((await fetch(`${base}/recordings/${recording.id}/media`, { headers: opHeaders })).status, 404);
});

test('cloud recording enforces chunk and total size quotas', async t => {
  const { base } = await setup(t, { MAX_RECORDING_CHUNK_BYTES: '10', MAX_RECORDING_BYTES: '15' });
  const opHeaders = { 'X-Pairing-Service-Key': serviceKey };
  await fetch(base + '/host', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start' })
  });
  const { recording } = await (await fetch(base + '/recordings', {
    method: 'POST',
    headers: { ...opHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Quota test' })
  })).json();

  // Chunk over 10 bytes rejected
  assert.equal((await fetch(`${base}/recordings/${recording.id}/chunks`, { method: 'POST', headers: opHeaders, body: Buffer.alloc(11, 1) })).status, 413);
  // 8 bytes accepted
  assert.equal((await fetch(`${base}/recordings/${recording.id}/chunks`, { method: 'POST', headers: opHeaders, body: Buffer.alloc(8, 2) })).status, 200);
  // Another 8 bytes exceeds 15-byte recording cap
  assert.equal((await fetch(`${base}/recordings/${recording.id}/chunks`, { method: 'POST', headers: opHeaders, body: Buffer.alloc(8, 3) })).status, 413);
});

test('formatSessionTranscriptVtt generates valid WebVTT cues with relative offsets', () => {
  const vtt = formatSessionTranscriptVtt({
    session: { id: 's1', startedAt: 1_700_000_000_000 },
    messages: [
      { id: '1', name: 'Ada', text: 'First note', createdAt: 1_700_000_005_500 },
      { id: '2', name: 'Bob', text: 'Arrow --> safe', createdAt: 1_700_000_070_000 }
    ]
  });
  assert.match(vtt, /^WEBVTT/);
  assert.match(vtt, /00:00:05\.500 --> 00:00:10\.500/);
  assert.match(vtt, /Ada: First note/);
  assert.match(vtt, /00:01:10\.000 --> 00:01:15\.000/);
  assert.match(vtt, /Bob: Arrow -> safe/);
});
