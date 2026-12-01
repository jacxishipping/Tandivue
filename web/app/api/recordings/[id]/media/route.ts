import { proxyOperatorMedia } from '../../../../../lib/gateway-bff';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return proxyOperatorMedia(request, `/recordings/${encodeURIComponent(id)}/media`);
}
