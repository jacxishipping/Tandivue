import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClientIpResolver } from './client-ip.mjs';

function request(xff, remoteAddress = '127.0.0.1') {
  return {
    headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
    socket: { remoteAddress },
  };
}

test('ignores X-Forwarded-For when no proxy hops are trusted', () => {
  const resolve = createClientIpResolver({});
  assert.equal(resolve(request('203.0.113.9', '10.0.0.5')), '10.0.0.5');
});

test('uses the hop appended by a single trusted proxy, not the client-supplied prefix', () => {
  const resolve = createClientIpResolver({ TRUST_PROXY_HOPS: '1' });
  assert.equal(resolve(request('spoofed.example, 198.51.100.7')), '198.51.100.7');
});

test('counts trusted proxies from the right for multiple proxies', () => {
  const resolve = createClientIpResolver({ TRUST_PROXY_HOPS: '2' });
  assert.equal(resolve(request('203.0.113.9, 10.0.0.2, 10.0.0.3')), '10.0.0.2');
});

test('falls back to the socket address when the chain is shorter than the trusted hops', () => {
  const resolve = createClientIpResolver({ TRUST_PROXY_HOPS: '2' });
  assert.equal(resolve(request('198.51.100.7', '10.0.0.5')), '10.0.0.5');
  assert.equal(resolve(request(undefined, '10.0.0.5')), '10.0.0.5');
});
