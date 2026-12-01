import { proxyOperatorRequest } from '../../../../../lib/gateway-bff';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return proxyOperatorRequest(request, `/history/sessions/${encodeURIComponent(id)}`, 'GET');
}
