import { proxyOperatorBinaryUpload } from '../../../../../lib/gateway-bff';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  return proxyOperatorBinaryUpload(request, `/recordings/${encodeURIComponent(id)}/chunks`);
}
