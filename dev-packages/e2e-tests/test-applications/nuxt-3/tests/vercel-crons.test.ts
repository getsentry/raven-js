import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem, waitForStreamedSpan } from '@sentry-internal/test-utils';

const PROXY_SERVER_NAME = 'nuxt-3';

function waitForCheckIn(monitorSlug: string, status: string): ReturnType<typeof waitForEnvelopeItem> {
  return waitForEnvelopeItem(PROXY_SERVER_NAME, envelope => {
    const item = envelope[1] as { monitor_slug?: string; status?: string };
    return envelope[0].type === 'check_in' && item.monitor_slug === monitorSlug && item.status === status;
  });
}

test('sends an in_progress and an ok check-in for a successful Vercel cron job', async ({ request }) => {
  const inProgressPromise = waitForCheckIn('/api/cron', 'in_progress');
  const okPromise = waitForCheckIn('/api/cron', 'ok');

  const response = await request.get('/api/cron', { headers: { 'User-Agent': 'vercel-cron/1.0' } });
  expect(response.status()).toBe(200);

  const [inProgress, ok] = await Promise.all([inProgressPromise, okPromise]);

  expect(inProgress[1]).toEqual(
    expect.objectContaining({
      check_in_id: expect.any(String),
      monitor_slug: '/api/cron',
      status: 'in_progress',
      monitor_config: { schedule: { type: 'crontab', value: '0 * * * *' }, max_runtime: 720 },
    }),
  );
  expect(ok[1]).toEqual(
    expect.objectContaining({
      check_in_id: (inProgress[1] as { check_in_id: string }).check_in_id,
      monitor_slug: '/api/cron',
      status: 'ok',
      duration: expect.any(Number),
    }),
  );
});

test('adds the cron attributes to the root span of a Vercel cron job', async ({ request }) => {
  const rootSpanPromise = waitForStreamedSpan(
    PROXY_SERVER_NAME,
    span => span.is_segment && span.attributes['url.path']?.value === '/api/cron',
  );

  await request.get('/api/cron', { headers: { 'User-Agent': 'vercel-cron/1.0' } });

  expect((await rootSpanPromise).attributes).toMatchObject({
    'faas.cron': { value: '0 * * * *', type: 'string' },
    'faas.trigger': { value: 'timer', type: 'string' },
  });
});

test('sends an error check-in for a failed Vercel cron job', async ({ request }) => {
  const inProgressPromise = waitForCheckIn('/api/cron-error', 'in_progress');
  const errorPromise = waitForCheckIn('/api/cron-error', 'error');

  const response = await request.get('/api/cron-error', { headers: { 'User-Agent': 'vercel-cron/1.0' } });
  expect(response.status()).toBe(500);

  const [inProgress, error] = await Promise.all([inProgressPromise, errorPromise]);

  expect(error[1]).toEqual(
    expect.objectContaining({
      check_in_id: (inProgress[1] as { check_in_id: string }).check_in_id,
      monitor_slug: '/api/cron-error',
      status: 'error',
      duration: expect.any(Number),
    }),
  );
});
