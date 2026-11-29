export function normalizePairingCode(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8);
}