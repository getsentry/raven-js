import type { Client, ServerTunnelOptions } from '@sentry/core';
import { getCurrentScope, makeDsn } from '@sentry/core';
import * as SentryNode from '@sentry/node';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serveTunnelIntegration } from '../../src/server';
import { POST } from '../../src/tunnel';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  getCurrentScope().setClient(undefined);
});

describe('serveTunnelIntegration', () => {
  it.each<{
    description: string;
    vercel: string;
    environment: string;
    options?: ServerTunnelOptions;
    intercept: boolean;
  }>([
    { description: 'self-hosted', vercel: '', environment: 'production', intercept: true },
    { description: 'vercel dev', vercel: '1', environment: 'development', intercept: true },
    { description: 'Vercel production', vercel: '1', environment: 'production', intercept: false },
    { description: 'Vercel preview', vercel: '1', environment: 'preview', intercept: false },
    { description: 'Vercel without VERCEL_ENV', vercel: '1', environment: '', intercept: false },
    {
      description: 'Vercel with interception explicitly enabled',
      vercel: '1',
      environment: 'production',
      options: { intercept: true },
      intercept: true,
    },
    {
      description: 'self-hosted with interception explicitly disabled',
      vercel: '',
      environment: 'production',
      options: { intercept: false },
      intercept: false,
    },
    {
      description: 'Vercel with interception undefined',
      vercel: '1',
      environment: 'production',
      options: { intercept: undefined },
      intercept: false,
    },
  ])('sets interception to $intercept on $description', ({ vercel, environment, options, intercept }) => {
    vi.stubEnv('VERCEL', vercel);
    vi.stubEnv('VERCEL_ENV', environment);
    const nodeServeTunnelIntegration = vi.spyOn(SentryNode, 'serveTunnelIntegration');

    serveTunnelIntegration(options);

    expect(nodeServeTunnelIntegration).toHaveBeenCalledWith({ intercept });
  });

  it('lets the generated Vercel route forward envelopes for an allowed browser DSN', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'production');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 202 }));
    const serverDsn = 'https://server@o1.ingest.sentry.io/1';
    const browserDsn = 'https://browser@o1.ingest.sentry.io/2';
    const options = {};
    const client = {
      getDsn: () => makeDsn(serverDsn),
      getOptions: () => options,
    } as unknown as Client;
    const integration = serveTunnelIntegration({ path: '/report', allowedDsns: [browserDsn] });
    integration.setup?.(client);
    getCurrentScope().setClient(client);
    const body = `${JSON.stringify({ dsn: browserDsn })}\n{"type":"event"}\n{"message":"test"}\n`;
    const request = new Request('https://example.com/report', {
      method: 'POST',
      headers: { 'content-length': String(new TextEncoder().encode(body).byteLength) },
      body,
    });

    const response = await POST(request);

    expect(response.status).toBe(202);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://o1.ingest.sentry.io/api/2/envelope/?sentry_version=7&sentry_key=browser',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
