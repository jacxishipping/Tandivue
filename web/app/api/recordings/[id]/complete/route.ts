import { proxyOperatorRequest } from '../../../../../lib/gateway-bff';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return proxyOperatorRequest(request, `/recordings/${encodeURIComponent(id)}/complete`, 'POST');
}
