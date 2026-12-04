import * as Sentry from '@sentry/nextjs';
import { NextResponse } from 'next/server';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const requestId = request.headers.get('x-request-id') ?? 'unknown';

  Sentry.setUser({ id: requestId });
  Sentry.setTag('request-id', requestId);

  // Keep the concurrent requests of the test overlapping.
  await new Promise(resolve => setTimeout(resolve, 100));

  Sentry.captureMessage(`edge-isolation ${requestId}`);

  return NextResponse.json({ requestId });
}
