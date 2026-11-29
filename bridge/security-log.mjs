import { createHash } from 'node:crypto';

/** Structured security audit events (stderr JSON). Ship to your SIEM from the gateway process. */
export function securityLog(event, fields = {}) {
  const record = { ts: new Date().toISOString(), event, ...fields };
  console.error(JSON.stringify(record));
}

export function hashForAudit(value) {
  if (typeof value !== 'string' || !value) return '';
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}