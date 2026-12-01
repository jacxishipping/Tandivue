import { configuredOrigin } from '../../bridge/origin.mjs';
import { requireDashboardSession } from './dashboard-auth';

async function resolveOperatorUpstream(request: Request) {
  const session = await requireDashboardSession(request);
  if (!session) return { error: Response.json({ error: 'Sign in required.' }, { status: 401 }) };

  const bridgeRaw = (
    process.env['PUBLIC_BRIDGE_URL'] ||
    request.headers.get('x-gateway-origin') ||
    new URL(request.url).searchParams.get('gateway') ||
    'http://localhost:8090'
  ).trim();

  let bridge: string;
  try {
    bridge = configuredOrigin(bridgeRaw, 'Gateway URL');
  } catch {
    return { error: Response.json({ error: 'Gateway URL is not configured.' }, { status: 503 }) };
  }

  const headers: Record<string, string> = {
    'X-Operator-Subject': session.subject,
  };
  const serviceKey = process.env['PAIRING_SERVICE_KEY'];
  if (serviceKey) headers['X-Pairing-Service-Key'] = serviceKey;
  else headers.Origin = process.env['WEB_ORIGIN'] || new URL(request.url).origin;

  return { bridge, headers };
}

export async function proxyOperatorRequest(
  request: Request,
  gatewayPath: string,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET',
) {
  const resolved = await resolveOperatorUpstream(request);
  if ('error' in resolved) return resolved.error;
  const { bridge, headers } = resolved;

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

export async function proxyOperatorBinaryUpload(request: Request, gatewayPath: string) {
  const resolved = await resolveOperatorUpstream(request);
  if ('error' in resolved) return resolved.error;
  const { bridge, headers } = resolved;
  headers['Content-Type'] = request.headers.get('content-type') || 'application/octet-stream';

  let gatewayResponse: Response;
  try {
    const bodyBuffer = await request.arrayBuffer();
    gatewayResponse = await fetch(new URL(gatewayPath, bridge), {
      method: 'POST',
      headers,
      body: bodyBuffer,
      cache: 'no-store',
      redirect: 'error',
    });
  } catch {
    return Response.json({ error: 'Could not reach the session gateway.' }, { status: 502 });
  }

  const text = await gatewayResponse.text();
  try {
    return Response.json(JSON.parse(text), { status: gatewayResponse.status });
  } catch {
    return Response.json({ error: 'The gateway did not return JSON.' }, { status: 502 });
  }
}

export async function proxyOperatorMedia(request: Request, gatewayPath: string) {
  const resolved = await resolveOperatorUpstream(request);
  if ('error' in resolved) return resolved.error;
  const { bridge, headers } = resolved;
  const range = request.headers.get('range');
  if (range) headers.Range = range;

  let gatewayResponse: Response;
  try {
    gatewayResponse = await fetch(new URL(gatewayPath, bridge), {
      method: 'GET',
      headers,
      cache: 'no-store',
      redirect: 'error',
    });
  } catch {
    return Response.json({ error: 'Could not reach the session gateway.' }, { status: 502 });
  }

  const outHeaders = new Headers();
  for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'content-disposition']) {
    const val = gatewayResponse.headers.get(name);
    if (val) outHeaders.set(name, val);
  }
  outHeaders.set('X-Content-Type-Options', 'nosniff');
  outHeaders.set('Cache-Control', 'no-store');
  return new Response(gatewayResponse.body, {
    status: gatewayResponse.status,
    headers: outHeaders,
  });
}
