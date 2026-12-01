import { proxyOperatorRequest } from '../../../../lib/gateway-bff';

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return proxyOperatorRequest(request, `/meetings/${encodeURIComponent(id)}`, 'PATCH');
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return proxyOperatorRequest(request, `/meetings/${encodeURIComponent(id)}`, 'DELETE');
}
