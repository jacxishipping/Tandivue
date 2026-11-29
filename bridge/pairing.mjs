import { randomBytes, timingSafeEqual } from 'node:crypto';

const CHARSET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function createPairingCode() {
  let raw = '';
  const bytes = randomBytes(8);
  for (let i = 0; i < 8; i++) raw += CHARSET[bytes[i] % CHARSET.length];
  return { raw, display: `${raw.slice(0, 4)}-${raw.slice(4)}` };
}

export function normalizePairingCode(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
}

export function pairingCodesMatch(a, b) {
  const left = normalizePairingCode(a);
  const right = normalizePairingCode(b);
  if (left.length !== 8 || right.length !== 8) return false;
  return timingSafeEqual(Buffer.from(left, 'utf8'), Buffer.from(right, 'utf8'));
}