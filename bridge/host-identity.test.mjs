import test from 'node:test';
import assert from 'node:assert/strict';
import { hostRegistration } from './host-identity.mjs';

test('published Windows host can register with the inherited Tandivue settings', () => {
  const fromPrefixed = hostRegistration({
    TANDIVUE_AGENT_REGISTRATION_SECRET: 'prefixed-secret',
    TANDIVUE_GATEWAY_TENANT_ID: 'jacxilabs',
  });
  assert.equal(fromPrefixed.secret, 'prefixed-secret');
  assert.equal(fromPrefixed.tenant, 'jacxilabs');

  const explicitWins = hostRegistration({
    AGENT_REGISTRATION_SECRET: 'explicit-secret',
    TANDIVUE_AGENT_REGISTRATION_SECRET: 'prefixed-secret',
    GATEWAY_TENANT_ID: 'explicit-tenant',
    TANDIVUE_GATEWAY_TENANT_ID: 'prefixed-tenant',
  });
  assert.equal(explicitWins.secret, 'explicit-secret');
  assert.equal(explicitWins.tenant, 'explicit-tenant');
  assert.deepEqual(hostRegistration({}), { secret: '', tenant: '' });
});
