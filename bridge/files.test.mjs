import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createGateway} from './server.mjs';
import {createBlobStore} from './blobs.mjs';

class FakeWSS { close(){} }

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
]);
const VALID_PNG_B64 = VALID_PNG.toString('base64');

function createSocketDoubles() {
  const peers = [];
  class Peer extends EventEmitter {
    readyState = 1;
    bufferedAmount = 0;
    sent = [];
    send(v) { this.sent.push(v); }
    close() { if (this.readyState !== 3) { this.readyState = 3; this.emit('close'); } }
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
    connect(gateway, session, options = {}) {
      const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
      const protocols = ['nsl1', `bearer.${token}`];
      if (options.admissionToken) protocols.push(`admit.${options.admissionToken}`);
      let denied = false;
      gateway.server.emit(
        'upgrade',
        {
          url: `/s/${session.id}?control=${options.control ? '1' : '0'}`,
          headers: { origin: 'http://localhost:3000', 'sec-websocket-protocol': protocols.join(', ') }
        },
        { write() {}, destroy() { denied = true; } },
        Buffer.alloc(0)
      );
      return denied ? null : peers.at(-1);
    }
  };
}

const key = 'c'.repeat(64);

async function setup(t, { env = {}, sdkMethods = {}, richClipboard = null } = {}) {
  const doubles = createSocketDoubles();
  const blobs = createBlobStore(env);
  const gateway = await createGateway(
    { HOST_TOKEN: key, ...env },
    {
      ws: doubles.ws,
      blobs,
      richClipboard: richClipboard || { supported: true, readImage: async () => null, writeImage: async () => {} },
      sdk: { createClient: () => ({ capabilities: async () => ({}), ...sdkMethods }) }
    }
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
  return { gateway, base, host, doubles, blobs };
}

test('session file transfer streams uploads, sanitizes names, enforces safe download headers, and cleans up on end', async t => {
  const { base, host, blobs } = await setup(t);
  const session = (await host({ action: 'start' })).data;
  const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
  const payload = Buffer.from('hello tandivue file transfer!\n');
  const expectedSha = createHash('sha256').update(payload).digest('hex');

  // Upload with path-traversal filename
  const uploadRes = await fetch(base + '/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'text/html',
      'X-File-Name': encodeURIComponent('../../evil/report<1>.html'),
      'X-Uploader-Name': encodeURIComponent('Alice')
    },
    body: payload
  });
  assert.equal(uploadRes.status, 201);
  const { file } = await uploadRes.json();
  assert.equal(file.name, 'report_1_.html');
  assert.equal(file.size, payload.length);
  assert.equal(file.sha256, expectedSha);
  assert.equal(file.uploaderName, 'Alice');

  // List files
  const listRes = await fetch(base + '/files', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.allowFiles, true);
  assert.equal(listData.files.length, 1);

  // Download file — must be attachment + application/octet-stream + nosniff
  const dlRes = await fetch(`${base}/files/${file.id}`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.headers.get('content-type'), 'application/octet-stream');
  assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(dlRes.headers.get('x-content-sha256'), expectedSha);
  assert.match(dlRes.headers.get('content-disposition') || '', /^attachment; filename="report_1_\.html"/);
  const downloaded = Buffer.from(await dlRes.arrayBuffer());
  assert.deepEqual(downloaded, payload);

  // Verify blob exists on disk before session end
  const blobPath = path.join(blobs.root, 'files', file.id);
  await fs.stat(blobPath);

  // Ending session deletes the file from disk
  await host({ action: 'end' });
  await new Promise(resolve => setTimeout(resolve, 40));
  await assert.rejects(() => fs.stat(blobPath), { code: 'ENOENT' });
});

test('file transfer enforces host toggle, size limits, quota, deleteFile, and waiting room admission', async t => {
  const { base, host } = await setup(t, { env: { MAX_FILE_BYTES: '100', MAX_SESSION_FILES_BYTES: '150' } });
  const session = (await host({ action: 'start', waitingRoom: true })).data;
  const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');

  // Unapproved guest blocked when waiting room is active
  const unapproved = await fetch(base + '/files', { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(unapproved.status, 403);

  // Host preview admission token works
  const admitHeader = { Authorization: `Bearer ${token}`, 'X-Admission-Token': session.hostAdmissionToken };

  // Empty upload rejected
  const emptyRes = await fetch(base + '/files', {
    method: 'POST',
    headers: { ...admitHeader, 'X-File-Name': 'empty.txt' },
    body: Buffer.alloc(0)
  });
  assert.equal(emptyRes.status, 400);

  // Oversized single file rejected
  const tooBig = await fetch(base + '/files', {
    method: 'POST',
    headers: { ...admitHeader, 'X-File-Name': 'big.bin' },
    body: Buffer.alloc(101, 1)
  });
  assert.equal(tooBig.status, 413);

  // First 90-byte file succeeds
  const firstRes = await fetch(base + '/files', {
    method: 'POST',
    headers: { ...admitHeader, 'X-File-Name': 'one.bin' },
    body: Buffer.alloc(90, 2)
  });
  assert.equal(firstRes.status, 201);
  const firstFile = (await firstRes.json()).file;

  // Second 70-byte file exceeds 150-byte session quota
  const secondRes = await fetch(base + '/files', {
    method: 'POST',
    headers: { ...admitHeader, 'X-File-Name': 'two.bin' },
    body: Buffer.alloc(70, 3)
  });
  assert.equal(secondRes.status, 413);

  // Host disables file sharing -> upload rejected with 403
  await host({ action: 'files', enabled: false });
  const disabledRes = await fetch(base + '/files', {
    method: 'POST',
    headers: { ...admitHeader, 'X-File-Name': 'three.bin' },
    body: Buffer.alloc(10, 4)
  });
  assert.equal(disabledRes.status, 403);

  // Host deletes the first file
  const afterDel = await host({ action: 'deleteFile', fileId: firstFile.id });
  assert.equal(afterDel.status, 200);
  assert.equal(afterDel.data.files.length, 0);
  const missingDl = await fetch(`${base}/files/${firstFile.id}`, { headers: admitHeader });
  assert.equal(missingDl.status, 404);
});

test('rich clipboard reads and writes PNG images, falls back to text on auto, and validates PNG magic bytes', async t => {
  let storedImage = null;
  let remoteImage = VALID_PNG_B64;
  const state = await setup(t, {
    sdkMethods: { clipboard: async () => 'fallback text', setClipboard: async () => {} },
    richClipboard: {
      supported: true,
      readImage: async () => remoteImage,
      writeImage: async b64 => { storedImage = b64; }
    }
  });
  await state.host({ action: 'start' });
  const session = (await state.host({ action: 'permission', control: true })).data;
  const peer = state.doubles.connect(state.gateway, session, { control: true });
  const credential = JSON.parse(peer.sent[0]).credential;
  const token = new URLSearchParams(new URL(session.link).hash.slice(1)).get('token');
  const postClip = body => fetch(state.base + '/clipboard', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Controller': credential },
    body: JSON.stringify(body)
  });

  // Read auto returns PNG when available
  const imgRead = await postClip({ read: true, format: 'auto' });
  assert.equal(imgRead.status, 200);
  assert.deepEqual(await imgRead.json(), { type: 'image/png', dataBase64: VALID_PNG_B64 });

  // Read auto falls back to text when no image on clipboard
  remoteImage = null;
  const txtRead = await postClip({ read: true, format: 'auto' });
  assert.equal(txtRead.status, 200);
  assert.deepEqual(await txtRead.json(), { text: 'fallback text' });

  // Explicit image read returns 404 when no image present
  const noImg = await postClip({ read: true, format: 'image' });
  assert.equal(noImg.status, 404);

  // Invalid PNG payload rejected with 400
  const badPng = await postClip({ type: 'image/png', dataBase64: Buffer.from('not a png file').toString('base64') });
  assert.equal(badPng.status, 400);
  assert.equal(storedImage, null);

  // Valid PNG write succeeds
  const goodPng = await postClip({ type: 'image/png', dataBase64: VALID_PNG_B64 });
  assert.equal(goodPng.status, 200);
  assert.equal(storedImage, VALID_PNG_B64);
});
