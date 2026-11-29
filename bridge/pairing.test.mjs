import test from 'node:test';
import assert from 'node:assert/strict';
import { createPairingCode, normalizePairingCode, pairingCodesMatch } from './pairing.mjs';

test('pairing codes normalize and match safely', () => {
  const { raw, display } = createPairingCode();
  assert.equal(raw.length, 8);
  assert.match(display, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.ok(pairingCodesMatch(raw, display));
  assert.ok(pairingCodesMatch(display.toLowerCase(), raw));
  assert.equal(normalizePairingCode(' abcd-efgh '), 'ABCDEFGH');
});