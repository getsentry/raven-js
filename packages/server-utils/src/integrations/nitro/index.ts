import type { IntegrationFn } from '@sentry/core';
import { defineIntegration } from '@sentry/core';
import { captureStorageEvents } from './captureStorageEvents';
import { captureTracingEvents } from './captureTracingEvents';
import type { NitroShouldHandleError } from './nitroTypes';
import { captureServerTimingHeaders } from './setServerTimingHeaders';
import { INTEGRATION_NAME } from './utils';

export interface NitroIntegrationOptions {
  /**
   * Create `middleware` spans for h3 middleware.
   *
   * @default true
   */
  middleware?: boolean;

  /**
   * Set `Server-Timing` response headers carrying the current `sentry-trace`/`baggage`, so the browser
   * SDK can connect a pageload trace to the backend trace.
   *
   * @default true
   */
  serverTiming?: boolean;

  /**
   * Create cache spans for unstorage operations.
   *
   * @default true
   */
  storage?: boolean;

  /**
   * Callback deciding whether an error that reaches Nitro's `error` hook should be captured and sent to Sentry.
   * The second argument is Nitro's error context, with the request `event` when the error came from a request.
   *
   * By default, all errors are sent except h3 `HTTPError`s with a 3xx or 4xx status.
   * Errors thrown by Nitro tasks are not passed to it.
   *
   * Set to `false` to turn off Sentry's capture of these errors; you can then capture them yourself with
   * `Sentry.captureException`.
   *
   * @example
   *
   * ```javascript
   * import { HTTPError } from 'nitro/h3';
   *
   * Sentry.init({
   *   integrations: [
   *     Sentry.nitroIntegration({
   *       shouldHandleError(error) {
   *         return !HTTPError.isError(error) || error.status >= 500;
   *       },
   *     }),
   *   ],
   * });
   * ```
   */
  shouldHandleError?: NitroShouldHandleError;
}

const _nitroIntegration = ((options: NitroIntegrationOptions = {}) => {
  const { middleware = true, serverTiming = true, storage = true, shouldHandleError } = options;

  return {
    name: INTEGRATION_NAME,
    setupOnce() {
      captureTracingEvents({ middleware });

      if (storage) {
        captureStorageEvents();
      }

      if (serverTiming) {
        captureServerTimingHeaders();
      }
    },
    getShouldHandleError() {
      return shouldHandleError;
    },
  };
}) satisfies IntegrationFn;

/**
 * Instruments a Nitro server via its `node:diagnostics_channel` tracing channels: HTTP server and
 * middleware spans (h3/srvx), cache spans (unstorage) and `Server-Timing` trace-propagation headers.
 * It subscribes to those channels, so it is inert unless a Nitro app (or a framework that enables the
 * same tracing channels) is running.
 *
 * Registered regardless of whether tracing is enabled, because trace propagation must work in
 * tracing-without-performance mode too; without tracing, the spans it starts are non-recording.
 * Errors are captured by the Nitro `error` hook of the `sentryNitro()` module or the `@sentry/nitro` runtime plugin,
 * which read `shouldHandleError` from this integration.
 */
export const nitroIntegration = defineIntegration(_nitroIntegration);
