import { configuredOrigin } from '../../../../bridge/origin.mjs';
import { normalizePairingCode } from '../../../lib/pairing.mjs';
import { requireDashboardSession } from '../../../lib/dashboard-auth';

type PairBody = { bridge?: string; code?: string };

export async function POST(request: Request) {
  const session = await requireDashboardSession(request);
  if (!session) return Response.json({ error: 'Sign in required.' }, { status: 401 });

  let body: PairBody;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }

  const code = normalizePairingCode(body.code || '');
  if (code.length !== 8) {
    return Response.json({ error: 'Enter the 8-character pairing code from the Windows app.' }, { status: 400 });
  }

  const bridgeRaw = (process.env['PUBLIC_BRIDGE_URL'] || body.bridge || '').trim();
  let bridge: string;
  try {
    bridge = configuredOrigin(bridgeRaw, 'Gateway URL');
  } catch {
    return Response.json({ error: 'Gateway URL is not configured.' }, { status: 503 });
  }

  const serviceKey = process.env['PAIRING_SERVICE_KEY'];
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (serviceKey) headers['X-Pairing-Service-Key'] = serviceKey;
  else headers.Origin = process.env['WEB_ORIGIN'] || new URL(request.url).origin;

  const gatewayResponse = await fetch(new URL('/pair', bridge), {
    method: 'POST',
    headers,
    body: JSON.stringify({ code }),
    cache: 'no-store',
    redirect: 'error',
  });

  let data: { error?: string; hostKey?: string; endpoint?: string };
  try {
    data = await gatewayResponse.json();
  } catch {
    return Response.json({ error: 'The gateway did not return JSON.' }, { status: 502 });
  }

  if (!gatewayResponse.ok) {
    return Response.json(
      { error: typeof data.error === 'string' ? data.error : 'Pairing failed.' },
      { status: gatewayResponse.status },
    );
  }

  if (typeof data.hostKey !== 'string' || data.hostKey.length < 32) {
    return Response.json({ error: 'The gateway returned an invalid pairing response.' }, { status: 502 });
  }

  const endpoint = configuredOrigin(typeof data.endpoint === 'string' ? data.endpoint : bridge, 'Gateway URL');
  return Response.json({ endpoint, hostKey: data.hostKey, operator: session.subject });
}