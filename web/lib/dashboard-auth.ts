import { createRemoteJWKSet, jwtVerify } from 'jose';
import { timingSafeEqual } from 'node:crypto';

export type DashboardSession = { subject: string; email?: string };

const mode = (process.env.DASHBOARD_AUTH_MODE || 'off').toLowerCase();

function safeEqual(a: string, b: string) {
  if (!a || !b || Buffer.byteLength(a) !== Buffer.byteLength(b)) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function basicSession(request: Request): DashboardSession | null {
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Basic ')) return null;
  const user = process.env.DASHBOARD_AUTH_USER;
  const pass = process.env.DASHBOARD_AUTH_PASSWORD;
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
  const jwksUrl = process.env.OIDC_JWKS_URL;
  const issuer = process.env.OIDC_ISSUER;
  const audience = process.env.OIDC_AUDIENCE;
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
  const headerName = process.env.DASHBOARD_AUTH_TRUSTED_HEADER || 'x-forwarded-email';
  const value = request.headers.get(headerName);
  if (!value?.trim()) return null;
  return { subject: value.trim(), email: value.trim() };
}

export async function requireDashboardSession(request: Request): Promise<DashboardSession | null> {
  if (mode === 'off') return { subject: 'anonymous' };
  if (mode === 'basic') return basicSession(request);
  if (mode === 'jwt') return jwtSession(request);
  if (mode === 'trusted-header') return trustedHeaderSession(request);
  return null;
}

export function dashboardAuthEnabled() {
  return mode !== 'off';
}