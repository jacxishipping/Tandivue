import { proxyOperatorRequest } from '../../../lib/gateway-bff';

export async function GET(request: Request) {
  return proxyOperatorRequest(request, '/meetings', 'GET');
}

export async function POST(request: Request) {
  return proxyOperatorRequest(request, '/meetings', 'POST');
}
