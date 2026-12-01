import { proxyOperatorRequest } from '../../../../lib/gateway-bff';

export async function GET(request: Request) {
  return proxyOperatorRequest(request, '/history/sessions', 'GET');
}
