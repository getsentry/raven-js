import { FAAS_CRON, FAAS_TRIGGER } from '@sentry/conventions/attributes';
import type { RequestEventData, Span } from '@sentry/core';
import {
  getCurrentScope,
  GLOBAL_OBJ,
  setCurrentClient,
  setHttpStatus,
  spanToJSON,
  startSpan,
  withIsolationScope,
} from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_RUNTIME_MINUTES, vercelCronsIntegration } from '../../src/integrations/vercel-crons';
import { getDefaultTestClientOptions, TestClient } from '../mocks/client';

const globalWithVercelCrons = GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryVercelCronsConfig?: string };

const CHECK_IN_ID = 'b5d5b5c7a3a74d4e9b0d2b8c1d1e2f3a';
const CLEANUP_CRON = { path: '/api/cron/cleanup', schedule: '0 5 * * *' };
const CLEANUP_MONITOR_CONFIG = { maxRuntime: MAX_RUNTIME_MINUTES, schedule: { type: 'crontab', value: '0 5 * * *' } };
const CRON_REQUEST: RequestEventData = {
  url: 'https://my-app.vercel.app/api/cron/cleanup',
  method: 'GET',
  headers: { 'user-agent': 'vercel-cron/1.0', 'x-vercel-cron-schedule': '0 5 * * *' },
};

function setUpClient(cronsJson: string, tracesSampleRate = 1): ReturnType<typeof vi.fn> {
  globalWithVercelCrons._sentryVercelCronsConfig = cronsJson;

  const client = new TestClient(
    getDefaultTestClientOptions({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      tracesSampleRate,
      integrations: [vercelCronsIntegration()],
    }),
  );
  setCurrentClient(client);
  client.init();

  const captureCheckIn = vi.fn(() => CHECK_IN_ID);
  Object.assign(client, { captureCheckIn });
  return captureCheckIn;
}

function handleRequest(request: RequestEventData, handler: (span: Span) => void = () => {}): void {
  withIsolationScope(isolationScope => {
    isolationScope.setSDKProcessingMetadata({ normalizedRequest: request });
    startSpan({ name: 'GET /api/cron/cleanup', op: 'http.server' }, handler);
  });
}

function finishedCheckIn(status: 'ok' | 'error'): Record<string, unknown> {
  return { checkInId: CHECK_IN_ID, monitorSlug: '/api/cron/cleanup', status, duration: expect.any(Number) };
}

describe('vercelCronsIntegration', () => {
  afterEach(() => {
    delete globalWithVercelCrons._sentryVercelCronsConfig;
    getCurrentScope().setClient(undefined);
  });

  it('sends an in_progress and an ok check-in for a cron request', () => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]));

    handleRequest(CRON_REQUEST);

    expect(captureCheckIn).toHaveBeenCalledTimes(2);
    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: '/api/cron/cleanup', status: 'in_progress' },
      CLEANUP_MONITOR_CONFIG,
      expect.anything(),
    );
    expect(captureCheckIn).toHaveBeenNthCalledWith(2, finishedCheckIn('ok'), CLEANUP_MONITOR_CONFIG, expect.anything());
  });

  it('adds the cron attributes to the root span of a cron request', () => {
    setUpClient(JSON.stringify([CLEANUP_CRON]));
    let rootSpan: Span | undefined;

    handleRequest(CRON_REQUEST, span => {
      rootSpan = span;
    });

    expect(spanToJSON(rootSpan!).attributes).toMatchObject({ [FAAS_CRON]: '0 5 * * *', [FAAS_TRIGGER]: 'timer' });
  });

  it('sends the check-ins for a request whose root span is not sampled', () => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]), 0);

    handleRequest(CRON_REQUEST);

    expect(captureCheckIn).toHaveBeenCalledTimes(2);
    expect(captureCheckIn).toHaveBeenLastCalledWith(finishedCheckIn('ok'), CLEANUP_MONITOR_CONFIG, expect.anything());
  });

  it('sends an error check-in when the cron job throws', () => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]));

    expect(() =>
      handleRequest(CRON_REQUEST, () => {
        throw new Error('Could not delete expired sessions');
      }),
    ).toThrow('Could not delete expired sessions');

    expect(captureCheckIn).toHaveBeenLastCalledWith(
      finishedCheckIn('error'),
      CLEANUP_MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it.each([
    ['redirect', 308],
    ['client error', 401],
    ['server error', 500],
  ])('sends an error check-in for a %s response', (_, statusCode) => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]));

    handleRequest(CRON_REQUEST, span => setHttpStatus(span, statusCode));

    expect(captureCheckIn).toHaveBeenLastCalledWith(
      finishedCheckIn('error'),
      CLEANUP_MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it('sends an ok check-in for a 200 response', () => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]));

    handleRequest(CRON_REQUEST, span => setHttpStatus(span, 200));

    expect(captureCheckIn).toHaveBeenLastCalledWith(finishedCheckIn('ok'), CLEANUP_MONITOR_CONFIG, expect.anything());
  });

  it('uses the full path with the query string as monitor slug', () => {
    const captureCheckIn = setUpClient(
      JSON.stringify([{ path: '/api/cron/report?format=csv', schedule: '0 5 * * *' }]),
    );

    handleRequest({ ...CRON_REQUEST, url: 'https://my-app.vercel.app/api/cron/report?format=csv' });

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: '/api/cron/report?format=csv', status: 'in_progress' },
      CLEANUP_MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it('matches a cron job by its query string when two cron jobs have the same pathname', () => {
    const captureCheckIn = setUpClient(
      JSON.stringify([
        { path: '/api/cron/report?format=csv', schedule: '0 5 * * *' },
        { path: '/api/cron/report?format=json', schedule: '0 6 * * *' },
      ]),
    );

    handleRequest({ ...CRON_REQUEST, url: 'https://my-app.vercel.app/api/cron/report?format=json' });

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: '/api/cron/report?format=json', status: 'in_progress' },
      { maxRuntime: MAX_RUNTIME_MINUTES, schedule: { type: 'crontab', value: '0 6 * * *' } },
      expect.anything(),
    );
  });

  it('matches a cron job by its pathname when the request has another query string', () => {
    const captureCheckIn = setUpClient(
      JSON.stringify([{ path: '/api/cron/report?format=csv', schedule: '0 5 * * *' }]),
    );

    handleRequest({ ...CRON_REQUEST, url: 'https://my-app.vercel.app/api/cron/report' });

    expect(captureCheckIn).toHaveBeenNthCalledWith(
      1,
      { monitorSlug: '/api/cron/report?format=csv', status: 'in_progress' },
      CLEANUP_MONITOR_CONFIG,
      expect.anything(),
    );
  });

  it('sends no check-in when the query string matches none of the cron jobs with the same pathname', () => {
    const captureCheckIn = setUpClient(
      JSON.stringify([
        { path: '/api/cron/report?format=csv', schedule: '0 5 * * *' },
        { path: '/api/cron/report?format=json', schedule: '0 6 * * *' },
      ]),
    );

    handleRequest({ ...CRON_REQUEST, url: 'https://my-app.vercel.app/api/cron/report?format=xml' });

    expect(captureCheckIn).not.toHaveBeenCalled();
  });

  it('sends no check-in and adds no cron attributes for a request without the vercel-cron user agent', () => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]));
    let rootSpan: Span | undefined;

    handleRequest(
      { ...CRON_REQUEST, headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5)' } },
      span => {
        rootSpan = span;
      },
    );

    expect(captureCheckIn).not.toHaveBeenCalled();
    expect(spanToJSON(rootSpan!).attributes).not.toHaveProperty(FAAS_CRON);
  });

  it('sends no check-in for a request to a path without a cron job', () => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]));

    handleRequest({ ...CRON_REQUEST, url: 'https://my-app.vercel.app/api/cron/cleanup/extra' });

    expect(captureCheckIn).not.toHaveBeenCalled();
  });

  it('sends one check-in pair when a cron request starts a second root span', () => {
    const captureCheckIn = setUpClient(JSON.stringify([CLEANUP_CRON]));

    handleRequest(CRON_REQUEST, () => {
      startSpan({ name: 'send cleanup report', forceTransaction: true }, () => {});
    });

    expect(captureCheckIn).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['no cron jobs', '[]'],
    ['a cron job without a schedule', JSON.stringify([{ path: '/api/cron/cleanup' }])],
    ['a cron job that is null', '[null]'],
    ['crons that are no array', JSON.stringify(CLEANUP_CRON)],
    ['invalid JSON', '[{"path":'],
  ])('sends no check-in for %s', (_, cronsJson) => {
    const captureCheckIn = setUpClient(cronsJson);

    handleRequest(CRON_REQUEST);

    expect(captureCheckIn).not.toHaveBeenCalled();
  });
});
