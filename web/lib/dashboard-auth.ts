import { createRemoteJWKSet } from 'jose/jwks/remote';
import { jwtVerify } from 'jose/jwt/verify';

export type DashboardSession = { subject: string; email?: string };

function readEnv(name: string) {
  return process.env[name] || '';
}

function authMode() {
  const configured = readEnv('DASHBOARD_AUTH_MODE').trim().toLowerCase();
  if (configured) return configured;
  // Fail closed in production: an unset mode must never mean anonymous access.
  return process.env.NODE_ENV === 'production' ? 'required' : 'off';
}

function safeEqual(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function basicSession(request: Request): DashboardSession | null {
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Basic ')) return null;
  const user = readEnv('DASHBOARD_AUTH_USER');
  const pass = readEnv('DASHBOARD_AUTH_PASSWORD');
  if (!user || !pass) return null;
  let decoded: string;
  try {
    decoded = atob(header.slice(6));
  } catch {
    return null;
  }
  const split = decoded.indexOf(':');
  if (split < 0) return null;
  const name = decoded.slice(0, split);
  const password = decoded.slice(split + 1);
  if (!safeEqual(name, user) || !safeEqual(password, pass)) return null;
  return { subject: user, email: user };
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

async function jwtSession(request: Request): Promise<DashboardSession | null> {
  const jwksUrl = readEnv('OIDC_JWKS_URL');
  const issuer = readEnv('OIDC_ISSUER');
  const audience = readEnv('OIDC_AUDIENCE');
  if (!jwksUrl || !issuer) return null;
  const cookieSession = request.headers.get('cookie')?.split(';').map((p) => p.trim()).find((p) => p.startsWith('tandivue_session='))?.split('=').slice(1).join('=');
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || cookieSession;
  if (!token) return null;
  jwks ||= createRemoteJWKSet(new URL(jwksUrl));
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      ...(audience ? { audience } : {}),
    });
    const subject = typeof payload.sub === 'string' ? payload.sub : '';
    if (!subject) return null;
    const email = typeof payload.email === 'string' ? payload.email : undefined;
    return { subject, email };
  } catch {
    return null;
  }
}

function trustedHeaderSession(request: Request): DashboardSession | null {
  // The header is only trustworthy behind a proxy that overwrites it. Require
  // an explicit acknowledgement so a direct request cannot impersonate a user.
  if (readEnv('DASHBOARD_AUTH_TRUST_PROXY') !== '1') return null;
  const headerName = readEnv('DASHBOARD_AUTH_TRUSTED_HEADER') || 'x-forwarded-email';
  const value = request.headers.get(headerName);
  if (!value?.trim()) return null;
  return { subject: value.trim(), email: value.trim() };
}

export async function requireDashboardSession(request: Request): Promise<DashboardSession | null> {
  const mode = authMode();
  if (mode === 'off') return { subject: 'anonymous' };
  if (mode === 'basic') return basicSession(request);
  if (mode === 'jwt') return jwtSession(request);
  if (mode === 'trusted-header') return trustedHeaderSession(request);
  return null;
}

export function dashboardAuthEnabled() {
  return authMode() !== 'off';
}
