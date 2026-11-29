import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createStreamMeter, formatElapsed, formatStreamStats} from '../web/lib/stream-stats.mjs';
import {viewerShortcut} from '../web/lib/viewer-shortcuts.mjs';
import {readParticipantName, sanitizeParticipantName, writeParticipantName} from '../web/lib/participant.mjs';

test('stream meter reports decoded rate from the frames inside the window', () => {
 const meter = createStreamMeter(1000);
 for (let index = 0; index <= 10; index++) {
  meter.noteFrame({bytes: 1000, width: 1920, height: 1080, now: index * 100});
 }
 const stats = meter.snapshot(1000);
 assert.equal(stats.width, 1920);
 assert.equal(stats.height, 1080);
 assert.equal(stats.fps, 10);
 assert.equal(stats.bitrate, 88_000);
 assert.equal(stats.quietMs, 0);
 assert.equal(formatStreamStats(stats), '1920×1080 · 10 fps decoded · 88 kb/s');
});

test('stream meter drops frames outside the window and marks a stall', () => {
 const meter = createStreamMeter(1000);
 meter.noteFrame({bytes: 500, width: 1280, height: 720, now: 0});
 meter.noteFrame({bytes: 500, width: 1280, height: 720, now: 100});
 const later = meter.snapshot(3000);
 assert.equal(later.fps, 0);
 assert.equal(later.quietMs, 2900);
 assert.match(formatStreamStats(later), /stalled/);
 assert.equal(formatStreamStats({width: 0, height: 0, fps: 0, bitrate: 0, quietMs: null}), 'Waiting for a decoded frame');
});

test('elapsed clock stays truthful at hour boundaries', () => {
 assert.equal(formatElapsed(0), '0:00');
 assert.equal(formatElapsed(59_000), '0:59');
 assert.equal(formatElapsed(61_000), '1:01');
 assert.equal(formatElapsed(3_661_000), '1:01:01');
 assert.equal(formatElapsed(Number.NaN), '0:00');
});

test('viewer shortcuts ignore fields, modifiers, and an active remote canvas', () => {
 assert.equal(viewerShortcut({code: 'KeyF'}), 'fullscreen');
 assert.equal(viewerShortcut({code: 'Digit2'}), 'fill');
 assert.equal(viewerShortcut({code: 'KeyC', field: true}), null);
 assert.equal(viewerShortcut({code: 'KeyF', ctrlKey: true}), null);
 assert.equal(viewerShortcut({code: 'KeyF', canvas: true, control: true}), null);
 assert.equal(viewerShortcut({code: 'Escape', canvas: true, control: false}), 'exit-fullscreen');
 assert.equal(viewerShortcut({code: 'KeyA'}), null);
});

test('participant names are trimmed, bounded, and stored', () => {
 const saved = new Map();
 const storage = {
  getItem: key => saved.get(key) ?? null,
  setItem: (key, value) => saved.set(key, value)
 };
 assert.equal(sanitizeParticipantName('  Ada\nLovelace  '), 'Ada Lovelace');
 assert.equal(sanitizeParticipantName('x'.repeat(50)).length, 40);
 assert.equal(writeParticipantName(storage, '   '), '');
 assert.equal(writeParticipantName(storage, '  Ada  '), 'Ada');
 assert.equal(readParticipantName(storage, 'Guest'), 'Ada');
 assert.equal(readParticipantName({getItem: () => '  '}, 'Guest'), 'Guest');
});
