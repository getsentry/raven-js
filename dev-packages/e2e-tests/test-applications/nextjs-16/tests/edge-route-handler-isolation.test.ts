import { expect, test } from '@playwright/test';
import { getRuntime, waitForError } from '@sentry-internal/test-utils';
import { isTurbopackDevMode } from './isDevMode';

test.skip(getRuntime() === 'cloudflare', 'OpenNext runs no edge runtime routes on Workers');

test('Should isolate the scope of concurrent edge route handler requests', async ({ request }) => {
  test.skip(
    isTurbopackDevMode,
    'With `experimental.sri`, the Next.js Turbopack dev server fails to run edge routes: it cannot find `subresource-integrity-manifest.js`',
  );

  const requestIds = Array.from({ length: 10 }, (_, i) => `request-${i}`);

  const messageEventPromises = requestIds.map(requestId =>
    waitForError('nextjs-16', event => event?.message === `edge-isolation ${requestId}`),
  );

  const responses = await Promise.all(
    requestIds.map(requestId =>
      request.get('/route-handler/edge-isolation', { headers: { 'x-request-id': requestId } }),
    ),
  );
  expect(responses.map(response => response.status())).toEqual(requestIds.map(() => 200));

  const messageEvents = await Promise.all(messageEventPromises);

  expect(messageEvents.map(event => ({ user: event.user?.id, tag: event.tags?.['request-id'] }))).toEqual(
    requestIds.map(requestId => ({ user: requestId, tag: requestId })),
  );
});
