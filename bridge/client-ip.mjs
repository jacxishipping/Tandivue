// Resolves the address used for rate limiting.
// X-Forwarded-For is only trusted when TRUST_PROXY_HOPS says how many reverse
// proxies sit in front of the gateway. The entry is taken from the right of the
// chain, so a client-supplied prefix cannot spoof it.
export function createClientIpResolver(env = process.env) {
  const hops = Math.max(0, Math.trunc(Number(env.TRUST_PROXY_HOPS || 0)) || 0);
  return function clientIp(req) {
    if (hops > 0) {
      const chain = String(req.headers?.['x-forwarded-for'] || '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean);
      const index = chain.length - hops;
      if (index >= 0 && chain[index]) return chain[index];
    }
    return req.socket?.remoteAddress || '';
  };
}
