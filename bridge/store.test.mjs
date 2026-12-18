import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {createGateway} from './server.mjs';
import {createStore} from './store.mjs';
import {generateMeetingIcs, formatSessionTranscriptMarkdown} from '../web/lib/ics.mjs';

class FakeWSS { close(){} }

const key = 'd'.repeat(64);
const serviceKey = 's'.repeat(64);

test('scheduled meetings, live transition, and session history persist across SQLite restarts', async t => {
  const dir = path.join(os.tmpdir(), `tandivue-store-test-${randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }).catch(() => {}));

  const startGateway = async () => {
    const gateway = await createGateway(
      { HOST_TOKEN: key, DATA_DIR: dir, PAIRING_SERVICE_KEY: serviceKey },
      { ws: { WebSocketServer: FakeWSS, WebSocket: EventEmitter }, sdk: { createClient: () => ({ capabilities: async () => ({}) }) } }
    );
    await new Promise(resolve => gateway.server.listen(0, '127.0.0.1', resolve));
    return {
      gateway,
      base: `http://127.0.0.1:${gateway.server.address().port}`
    };
  };

  const first = await startGateway();
  t.after(() => first.gateway.close().catch(() => {}));

  // Unauthenticated /meetings rejected when PAIRING_SERVICE_KEY is set
  const unauth = await fetch(first.base + '/meetings', { headers: { Origin: 'http://localhost:3000' } });
  assert.equal(unauth.status, 403);

  // Operator schedules a meeting via BFF service key
  const startAt = Date.now() + 3600000;
  const createRes = await fetch(first.base + '/meetings', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Pairing-Service-Key': serviceKey,
      'X-Operator-Subject': 'alice@example.com'
    },
    body: JSON.stringify({
      title: 'Architecture Walkthrough',
      scheduledStart: startAt,
      scheduledEnd: startAt + 1800000,
      waitingRoom: true,
      allowControl: true,
      allowFiles: false
    })
  });
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.meeting.title, 'Architecture Walkthrough');
  assert.equal(created.meeting.waitingRoom, true);
  assert.equal(created.meeting.allowControl, true);
  assert.equal(created.meeting.allowFiles, false);
  assert.match(created.link, /\/m\/.+#endpoint=/);

  // Guest with wrong secret rejected
  const badJoin = await fetch(`${first.base}/meetings/${created.meeting.id}/join`, {
    headers: { Authorization: 'Bearer wrong-secret' }
  });
  assert.equal(badJoin.status, 403);

  // Guest with valid secret sees scheduled status
  const schedJoin = await fetch(`${first.base}/meetings/${created.meeting.id}/join`, {
    headers: { Authorization: `Bearer ${created.joinSecret}` }
  });
  assert.equal(schedJoin.status, 200);
  const schedData = await schedJoin.json();
  assert.equal(schedData.status, 'scheduled');
  assert.equal(schedData.meeting.title, 'Architecture Walkthrough');

  // Host starts session bound to this meeting -> inherits meeting defaults
  const startRes = await fetch(first.base + '/host', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start', meetingId: created.meeting.id })
  });
  assert.equal(startRes.status, 200);
  const liveSnap = await startRes.json();
  assert.equal(liveSnap.meetingId, created.meeting.id);
  assert.equal(liveSnap.waitingRoom, true);
  assert.equal(liveSnap.control, true);
  assert.equal(liveSnap.allowFiles, false);

  // Guest polling /meetings/:id/join now sees live + sessionId + sessionToken
  const liveJoin = await fetch(`${first.base}/meetings/${created.meeting.id}/join`, {
    headers: { Authorization: `Bearer ${created.joinSecret}` }
  });
  assert.equal(liveJoin.status, 200);
  const liveData = await liveJoin.json();
  assert.equal(liveData.status, 'live');
  assert.equal(liveData.sessionId, liveSnap.id);
  assert.ok(liveData.sessionToken);

  // Post a chat message using host preview admission token
  const msgRes = await fetch(first.base + '/activity', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${liveData.sessionToken}`,
      'X-Admission-Token': liveSnap.hostAdmissionToken,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ type: 'message', name: 'Alice', text: 'Persisted note!' })
  });
  assert.equal(msgRes.status, 201);

  // End session and close gateway completely
  await fetch(first.base + '/host', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'end' })
  });
  await first.gateway.close();

  // Start a brand-new gateway against the same DATA_DIR -> history & meeting survive!
  const second = await startGateway();
  t.after(() => second.gateway.close().catch(() => {}));

  const sessionsRes = await fetch(second.base + '/history/sessions', {
    headers: { 'X-Pairing-Service-Key': serviceKey }
  });
  assert.equal(sessionsRes.status, 200);
  const { sessions } = await sessionsRes.json();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].id, liveSnap.id);
  assert.equal(sessions[0].meetingTitle, 'Architecture Walkthrough');
  assert.equal(sessions[0].messageCount, 1);
  assert.ok(sessions[0].endedAt);

  const detailRes = await fetch(`${second.base}/history/sessions/${liveSnap.id}`, {
    headers: { 'X-Pairing-Service-Key': serviceKey }
  });
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.messages.length, 1);
  assert.equal(detail.messages[0].text, 'Persisted note!');

  // Guest checking ended meeting sees ended status
  const endedJoin = await fetch(`${second.base}/meetings/${created.meeting.id}/join`, {
    headers: { Authorization: `Bearer ${created.joinSecret}` }
  });
  assert.equal(endedJoin.status, 200);
  assert.equal((await endedJoin.json()).status, 'ended');
});

test('SQLite store prunes old ended sessions and cascading messages', () => {
  const store = createStore({});
  try {
    store.recordSessionStart({ id: 'old-session', startedAt: 1000 });
    store.appendMessage({ id: 'm1', sessionId: 'old-session', senderName: 'A', text: 'old', createdAt: 1100 });
    const oldRecording = store.createRecording({ sessionId: 'old-session', title: 'old recording', mime: 'video/webm', createdAt: 1200 });
    store.recordSessionEnd('old-session', { endedAt: 2000, endReason: 'ended' });

    store.recordSessionStart({ id: 'new-session', startedAt: 9000 });
    store.appendMessage({ id: 'm2', sessionId: 'new-session', senderName: 'B', text: 'recent', createdAt: 9100 });
    store.recordSessionEnd('new-session', { endedAt: 9500, endReason: 'ended' });

    const pruned = store.pruneHistory(5000);
    assert.equal(pruned.sessionsDeleted, 1);
    assert.deepEqual(pruned.recordingBlobKeys, [oldRecording.blobKey]);
    assert.equal(store.getSessionDetail('old-session'), null);
    assert.equal(store.getSessionDetail('new-session')?.messages.length, 1);
  } finally {
    store.close();
  }
});

test('generateMeetingIcs and formatSessionTranscriptMarkdown produce valid exports', () => {
  const ics = generateMeetingIcs({
    id: 'meet-123',
    title: 'Sprint Sync, Q4',
    scheduledStart: Date.UTC(2026, 11, 1, 15, 0, 0),
    scheduledEnd: Date.UTC(2026, 11, 1, 16, 0, 0),
    link: 'https://tandivue.jacxilabs.com/m/meet-123#token=abc',
    now: Date.UTC(2026, 11, 1, 14, 0, 0)
  });
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /SUMMARY:Sprint Sync\\, Q4/);
  assert.match(ics, /DTSTART:20261201T150000Z/);
  assert.match(ics, /DTEND:20261201T160000Z/);
  assert.match(ics, /END:VCALENDAR/);

  const md = formatSessionTranscriptMarkdown({
    session: { id: 'sess-1', meetingTitle: 'Sprint Sync', startedAt: Date.UTC(2026, 11, 1, 15, 0, 0), endedAt: Date.UTC(2026, 11, 1, 15, 30, 0), peakViewers: 3 },
    messages: [{ id: 'm1', name: 'Ada', text: 'Looks good!', createdAt: Date.UTC(2026, 11, 1, 15, 5, 0) }]
  });
  assert.match(md, /# Sprint Sync/);
  assert.match(md, /\*\*Peak viewers:\*\* 3/);
  assert.match(md, /\*\*Ada\*\*.*Looks good!/);
});
