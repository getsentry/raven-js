import { expect, test } from '@playwright/test';
import { getRuntime, waitForError } from '@sentry-internal/test-utils';

test.skip(getRuntime() === 'cloudflare', 'OpenNext runs no edge runtime routes on Workers');

test('Should isolate the scope of concurrent edge route handler requests', async ({ request }) => {
  const requestIds = Array.from({ length: 10 }, (_, i) => `request-${i}`);

  const messageEventPromises = requestIds.map(requestId =>
    waitForError('nextjs-16', event => event?.message === `edge-isolation ${requestId}`),
  );

  await Promise.all(
    requestIds.map(requestId =>
      request.get('/route-handler/edge-isolation', { headers: { 'x-request-id': requestId } }),
    ),
  );

  const messageEvents = await Promise.all(messageEventPromises);

  expect(messageEvents.map(event => ({ user: event.user?.id, tag: event.tags?.['request-id'] }))).toEqual(
    requestIds.map(requestId => ({ user: requestId, tag: requestId })),
  );
});
