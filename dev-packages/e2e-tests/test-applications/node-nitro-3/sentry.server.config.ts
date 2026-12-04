import * as Sentry from '@sentry/node';
import { HTTPError } from 'nitro/h3';

Sentry.init({
  environment: 'qa', // dynamic sampling bias to keep transactions
  dsn: process.env.E2E_TEST_DSN,
  tunnel: `http://localhost:3031/`, // proxy server
  tracesSampleRate: 1,
  integrations: [
    Sentry.nitroIntegration({
      // Also keeps the default of skipping `HTTPError`s with a 4xx status.
      shouldHandleError: error =>
        !(HTTPError.isError(error) && (error.status < 500 || error.message === 'Ignored test error')),
    }),
  ],
});
