import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {equal, secret} from './policy.mjs';

function hashSecret(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function mapMeeting(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    scheduledStart: row.scheduled_start,
    scheduledEnd: row.scheduled_end ?? null,
    hostSubject: row.host_subject,
    waitingRoom: !!row.waiting_room,
    allowControl: !!row.allow_control,
    allowFiles: !!row.allow_files,
    status: row.status,
    activeSessionId: row.active_session_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    meetingId: row.meeting_id ?? null,
    meetingTitle: row.meeting_title ?? null,
    hostSubject: row.host_subject ?? null,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? null,
    peakViewers: row.peak_viewers ?? 0,
    endReason: row.end_reason ?? null,
    messageCount: typeof row.message_count === 'number' ? row.message_count : undefined,
    recordingCount: typeof row.recording_count === 'number' ? row.recording_count : undefined,
  };
}

export function createStore(env = process.env) {
  const dbPath = env.DB_PATH
    ? path.resolve(env.DB_PATH)
    : env.DATA_DIR
      ? path.resolve(env.DATA_DIR, 'tandivue.db')
      : ':memory:';

  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
  }
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS meetings (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      scheduled_start INTEGER NOT NULL,
      scheduled_end INTEGER,
      host_subject TEXT NOT NULL,
      join_secret_hash TEXT NOT NULL,
      waiting_room INTEGER NOT NULL DEFAULT 1,
      allow_control INTEGER NOT NULL DEFAULT 0,
      allow_files INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'scheduled',
      active_session_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      meeting_id TEXT REFERENCES meetings(id) ON DELETE SET NULL,
      host_subject TEXT,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      peak_viewers INTEGER NOT NULL DEFAULT 0,
      end_reason TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      sender_name TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS annotations (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      color TEXT NOT NULL,
      points_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS recordings (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      duration_ms INTEGER,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      mime TEXT NOT NULL,
      blob_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'uploading',
      created_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_meetings_start ON meetings(scheduled_start);
    CREATE INDEX IF NOT EXISTS idx_sessions_start ON sessions(started_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_annotations_session ON annotations(session_id, created_at);
  `);

  const stmts = {
    insertMeeting: db.prepare(`
      INSERT INTO meetings (
        id, title, scheduled_start, scheduled_end, host_subject,
        join_secret_hash, waiting_room, allow_control, allow_files,
        status, active_session_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', NULL, ?, ?)
    `),
    getMeeting: db.prepare('SELECT * FROM meetings WHERE id = ?'),
    listMeetings: db.prepare('SELECT * FROM meetings ORDER BY scheduled_start ASC LIMIT ?'),
    updateMeeting: db.prepare(`
      UPDATE meetings
      SET title = ?, scheduled_start = ?, scheduled_end = ?, waiting_room = ?, allow_control = ?, allow_files = ?, status = ?, updated_at = ?
      WHERE id = ?
    `),
    deleteMeeting: db.prepare('DELETE FROM meetings WHERE id = ?'),
    setMeetingLive: db.prepare("UPDATE meetings SET status = 'live', active_session_id = ?, updated_at = ? WHERE id = ?"),
    endMeetingBySession: db.prepare("UPDATE meetings SET status = 'ended', active_session_id = NULL, updated_at = ? WHERE active_session_id = ?"),
    insertSession: db.prepare(`
      INSERT INTO sessions (id, meeting_id, host_subject, started_at, ended_at, peak_viewers, end_reason)
      VALUES (?, ?, ?, ?, NULL, 0, NULL)
    `),
    updatePeakViewers: db.prepare('UPDATE sessions SET peak_viewers = MAX(peak_viewers, ?) WHERE id = ?'),
    endSession: db.prepare('UPDATE sessions SET ended_at = ?, end_reason = ? WHERE id = ? AND ended_at IS NULL'),
    insertMessage: db.prepare('INSERT INTO messages (id, session_id, sender_name, text, created_at) VALUES (?, ?, ?, ?, ?)'),
    insertAnnotation: db.prepare('INSERT INTO annotations (id, session_id, color, points_json, created_at) VALUES (?, ?, ?, ?, ?)'),
    clearAnnotations: db.prepare('DELETE FROM annotations WHERE session_id = ?'),
    listSessions: db.prepare(`
      SELECT s.*, m.title AS meeting_title,
        (SELECT COUNT(*) FROM messages msg WHERE msg.session_id = s.id) AS message_count,
        (SELECT COUNT(*) FROM recordings rec WHERE rec.session_id = s.id AND rec.status = 'ready') AS recording_count
      FROM sessions s
      LEFT JOIN meetings m ON m.id = s.meeting_id
      ORDER BY s.started_at DESC
      LIMIT ?
    `),
    getSession: db.prepare(`
      SELECT s.*, m.title AS meeting_title
      FROM sessions s
      LEFT JOIN meetings m ON m.id = s.meeting_id
      WHERE s.id = ?
    `),
    getSessionMessages: db.prepare('SELECT id, sender_name AS name, text, created_at AS createdAt FROM messages WHERE session_id = ? ORDER BY created_at ASC'),
    getSessionAnnotations: db.prepare('SELECT id, color, points_json, created_at AS createdAt FROM annotations WHERE session_id = ? ORDER BY created_at ASC'),
    getSessionRecordings: db.prepare('SELECT id, session_id AS sessionId, title, duration_ms AS durationMs, size_bytes AS sizeBytes, mime, blob_key AS blobKey, status, created_at AS createdAt FROM recordings WHERE session_id = ? ORDER BY created_at ASC'),
    insertRecording: db.prepare(`
      INSERT INTO recordings (id, session_id, title, duration_ms, size_bytes, mime, blob_key, status, created_at)
      VALUES (?, ?, ?, NULL, 0, ?, ?, 'uploading', ?)
    `),
    getRecording: db.prepare('SELECT id, session_id AS sessionId, title, duration_ms AS durationMs, size_bytes AS sizeBytes, mime, blob_key AS blobKey, status, created_at AS createdAt FROM recordings WHERE id = ?'),
    listRecordings: db.prepare('SELECT id, session_id AS sessionId, title, duration_ms AS durationMs, size_bytes AS sizeBytes, mime, blob_key AS blobKey, status, created_at AS createdAt FROM recordings ORDER BY created_at DESC LIMIT ?'),
    updateRecordingSize: db.prepare('UPDATE recordings SET size_bytes = ? WHERE id = ?'),
    completeRecording: db.prepare("UPDATE recordings SET status = 'ready', duration_ms = ?, size_bytes = ? WHERE id = ?"),
    failRecording: db.prepare("UPDATE recordings SET status = 'failed' WHERE id = ?"),
    deleteRecording: db.prepare('DELETE FROM recordings WHERE id = ?'),
    totalRecordingBytes: db.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM recordings WHERE status IN ('uploading', 'ready')"),
    pruneOldSessions: db.prepare('DELETE FROM sessions WHERE ended_at IS NOT NULL AND ended_at < ?'),
    pruneOldMeetings: db.prepare("DELETE FROM meetings WHERE status IN ('ended', 'cancelled') AND updated_at < ?"),
    pruneRecordingBlobs: db.prepare('SELECT blob_key AS blobKey FROM recordings WHERE session_id IN (SELECT id FROM sessions WHERE ended_at IS NOT NULL AND ended_at < ?)'),
  };

  function createMeeting({ title, scheduledStart, scheduledEnd = null, hostSubject = 'operator', waitingRoom = true, allowControl = false, allowFiles = true, now = Date.now() }) {
    const id = randomUUID();
    const joinSecret = secret();
    stmts.insertMeeting.run(
      id,
      title,
      scheduledStart,
      scheduledEnd,
      hostSubject,
      hashSecret(joinSecret),
      waitingRoom ? 1 : 0,
      allowControl ? 1 : 0,
      allowFiles ? 1 : 0,
      now,
      now
    );
    return { meeting: mapMeeting(stmts.getMeeting.get(id)), joinSecret };
  }

  function listMeetings(limit = 50) {
    return stmts.listMeetings.all(limit).map(mapMeeting);
  }

  function getMeeting(id) {
    return mapMeeting(stmts.getMeeting.get(id));
  }

  function verifyMeetingJoin(id, joinSecret) {
    if (typeof id !== 'string' || typeof joinSecret !== 'string' || !joinSecret) return null;
    const row = stmts.getMeeting.get(id);
    if (!row) return null;
    if (!equal(hashSecret(joinSecret), row.join_secret_hash)) return null;
    return mapMeeting(row);
  }

  function updateMeeting(id, patch, now = Date.now()) {
    const existing = stmts.getMeeting.get(id);
    if (!existing) return null;
    const title = typeof patch.title === 'string' ? patch.title : existing.title;
    const scheduledStart = typeof patch.scheduledStart === 'number' ? patch.scheduledStart : existing.scheduled_start;
    const scheduledEnd = patch.scheduledEnd !== undefined ? patch.scheduledEnd : existing.scheduled_end;
    const waitingRoom = typeof patch.waitingRoom === 'boolean' ? (patch.waitingRoom ? 1 : 0) : existing.waiting_room;
    const allowControl = typeof patch.allowControl === 'boolean' ? (patch.allowControl ? 1 : 0) : existing.allow_control;
    const allowFiles = typeof patch.allowFiles === 'boolean' ? (patch.allowFiles ? 1 : 0) : existing.allow_files;
    const status = typeof patch.status === 'string' ? patch.status : existing.status;
    stmts.updateMeeting.run(title, scheduledStart, scheduledEnd, waitingRoom, allowControl, allowFiles, status, now, id);
    return mapMeeting(stmts.getMeeting.get(id));
  }

  function deleteMeeting(id) {
    const result = stmts.deleteMeeting.run(id);
    return result.changes > 0;
  }

  function setMeetingLive(meetingId, sessionId, now = Date.now()) {
    stmts.setMeetingLive.run(sessionId, now, meetingId);
  }

  function endMeetingSession(sessionId, now = Date.now()) {
    if (!sessionId) return;
    stmts.endMeetingBySession.run(now, sessionId);
  }

  function recordSessionStart({ id, meetingId = null, hostSubject = null, startedAt = Date.now() }) {
    stmts.insertSession.run(id, meetingId, hostSubject, startedAt);
  }

  function recordSessionPeakViewers(id, viewerCount) {
    if (!id) return;
    stmts.updatePeakViewers.run(viewerCount, id);
  }

  function recordSessionEnd(id, { endedAt = Date.now(), endReason = 'ended' } = {}) {
    if (!id) return;
    stmts.endSession.run(endedAt, endReason, id);
    stmts.endMeetingBySession.run(endedAt, id);
  }

  function appendMessage({ id, sessionId, senderName, text, createdAt }) {
    stmts.insertMessage.run(id, sessionId, senderName, text, createdAt);
  }

  function appendAnnotation({ id, sessionId, color, points, createdAt }) {
    stmts.insertAnnotation.run(id, sessionId, color, JSON.stringify(points), createdAt);
  }

  function clearSessionAnnotations(sessionId) {
    stmts.clearAnnotations.run(sessionId);
  }

  function listSessions(limit = 50) {
    return stmts.listSessions.all(limit).map(mapSession);
  }

  function getSessionDetail(id) {
    const row = stmts.getSession.get(id);
    if (!row) return null;
    const messages = stmts.getSessionMessages.all(id);
    const annotations = stmts.getSessionAnnotations.all(id).map(a => ({
      id: a.id,
      color: a.color,
      points: JSON.parse(a.points_json),
      createdAt: a.createdAt,
    }));
    const recordings = stmts.getSessionRecordings.all(id);
    return { session: mapSession(row), messages, annotations, recordings };
  }

  function createRecording({ id = randomUUID(), sessionId, title, mime = 'video/webm', blobKey = id, createdAt = Date.now() }) {
    stmts.insertRecording.run(id, sessionId, title, mime, blobKey, createdAt);
    return stmts.getRecording.get(id);
  }

  function getRecording(id) {
    return stmts.getRecording.get(id) || null;
  }

  function listRecordings(limit = 50) {
    return stmts.listRecordings.all(limit);
  }

  function updateRecordingSize(id, sizeBytes) {
    stmts.updateRecordingSize.run(sizeBytes, id);
  }

  function completeRecording(id, { durationMs = null, sizeBytes = 0 } = {}) {
    stmts.completeRecording.run(durationMs, sizeBytes, id);
    return stmts.getRecording.get(id) || null;
  }

  function failRecording(id) {
    stmts.failRecording.run(id);
  }

  function deleteRecording(id) {
    const existing = stmts.getRecording.get(id);
    if (!existing) return null;
    stmts.deleteRecording.run(id);
    return existing;
  }

  function totalRecordingBytes() {
    const row = stmts.totalRecordingBytes.get();
    return Number(row?.total || 0);
  }

  function pruneHistory(cutoffMs) {
    const recordingBlobKeys = stmts.pruneRecordingBlobs.all(cutoffMs).map(row => row.blobKey);
    const sessionsDeleted = stmts.pruneOldSessions.run(cutoffMs).changes;
    const meetingsDeleted = stmts.pruneOldMeetings.run(cutoffMs).changes;
    return { sessionsDeleted, meetingsDeleted, recordingBlobKeys };
  }

  function close() {
    try { db.close(); } catch { /* already closed */ }
  }

  return {
    dbPath,
    db,
    createMeeting,
    listMeetings,
    getMeeting,
    verifyMeetingJoin,
    updateMeeting,
    deleteMeeting,
    setMeetingLive,
    endMeetingSession,
    recordSessionStart,
    recordSessionPeakViewers,
    recordSessionEnd,
    appendMessage,
    appendAnnotation,
    clearSessionAnnotations,
    listSessions,
    getSessionDetail,
    createRecording,
    getRecording,
    listRecordings,
    updateRecordingSize,
    completeRecording,
    failRecording,
    deleteRecording,
    totalRecordingBytes,
    pruneHistory,
    close,
  };
}
