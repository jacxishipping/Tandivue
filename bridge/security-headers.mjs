export function pairingServiceKey(headers) {
  const raw = headers['x-pairing-service-key'];
  return typeof raw === 'string' ? raw : undefined;
}

export function agentRegistrationSecret(headers) {
  const raw = headers['x-agent-registration-secret'];
  return typeof raw === 'string' ? raw : undefined;
}