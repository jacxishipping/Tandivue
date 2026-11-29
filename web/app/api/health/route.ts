export function GET() {
  return Response.json({
    service: 'tandivue-web',
    status: 'ready',
    uptimeSec: Math.floor(process.uptime()),
    node: process.version,
    build: process.env.BUILD_SHA ?? null,
    gatewayHint: 'Stream sessions terminate on the edge gateway, not this Next.js process.',
  });
}
