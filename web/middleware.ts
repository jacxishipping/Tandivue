import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { dashboardAuthEnabled, requireDashboardSession } from './lib/dashboard-auth';

export async function middleware(request: NextRequest) {
  if (!dashboardAuthEnabled()) return NextResponse.next();
  const session = await requireDashboardSession(request);
  if (session) return NextResponse.next();
  if (request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Sign in required.' }, { status: 401 });
  }
  return new NextResponse('Sign in required.', {
    status: 401,
    headers: { 'WWW-Authenticate': 'Basic realm="Tandivue dashboard", charset="UTF-8"' },
  });
}

export const config = {
  matcher: ['/', '/api/pair', '/api/meetings/:path*', '/api/history/:path*', '/api/recordings/:path*'],
};