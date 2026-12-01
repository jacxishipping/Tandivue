import { configuredOrigin } from '../../bridge/origin.mjs';
import { requireDashboardSession } from './dashboard-auth';

export async function proxyOperatorRequest(
  request: Request,
  gatewayPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
) {
  const session = await requireDashboardSession(request);
  if (!session) return Response.json({ error: 'Sign in required.' }, { status: 401 });

  const bridgeRaw = (
    process.env['PUBLIC_BRIDGE_URL'] ||
    request.headers.get('x-gateway-origin') ||
    'http://localhost:8090'
  ).trim();

  let bridge: string;
  try {
    bridge = configuredOrigin(bridgeRaw, 'Gateway URL');
  } catch {
    return Response.json({ error: 'Gateway URL is not configured.' }, { status: 503 });
  }

  const headers: Record<string, string> = {
    'X-Operator-Subject': session.subject,
  };
  const serviceKey = process.env['PAIRING_SERVICE_KEY'];
  if (serviceKey) headers['X-Pairing-Service-Key'] = serviceKey;
  else headers.Origin = process.env['WEB_ORIGIN'] || new URL(request.url).origin;

  let bodyText: string | undefined;
  if (method === 'POST' || method === 'PATCH') {
    headers['Content-Type'] = 'application/json';
    bodyText = await request.text();
  }

  let gatewayResponse: Response;
  try {
    gatewayResponse = await fetch(new URL(gatewayPath, bridge), {
      method,
      headers,
      ...(bodyText !== undefined ? { body: bodyText } : {}),
      cache: 'no-store',
      redirect: 'error',
    });
  } catch {
    return Response.json({ error: 'Could not reach the session gateway.' }, { status: 502 });
  }

  const text = await gatewayResponse.text();
  try {
    const json = JSON.parse(text);
    return Response.json(json, { status: gatewayResponse.status });
  } catch {
    return Response.json({ error: 'The gateway did not return JSON.' }, { status: 502 });
  }
}
