export function hostRegistration(env = process.env) {
  return {
    secret: env.AGENT_REGISTRATION_SECRET || env.TANDIVUE_AGENT_REGISTRATION_SECRET || '',
    tenant: env.GATEWAY_TENANT_ID || env.TANDIVUE_GATEWAY_TENANT_ID || '',
  };
}
