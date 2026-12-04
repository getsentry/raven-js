import type { Integration } from '@sentry/core';
import { captureException, getClient, isAlreadyCaptured, parseUrl } from '@sentry/core';
import { flushIfServerless } from '@sentry/core/server';
import type { NitroCapturedErrorContext, NitroShouldHandleError } from './nitroTypes';
import { defaultShouldHandleError, INTEGRATION_NAME, isH3HTTPError } from './utils';

/** The `nitroIntegration` instance, as the error capture reads it from the client. */
export interface NitroIntegration extends Integration {
  getShouldHandleError?: () => NitroShouldHandleError | undefined;
}

function extractErrorContext(errorContext: NitroCapturedErrorContext | undefined): Record<string, unknown> {
  const ctx: Record<string, unknown> = {};

  if (!errorContext) {
    return ctx;
  }

  if (errorContext.event) {
    ctx.method = errorContext.event.req.method;
    ctx.path = parseUrl(errorContext.event.req.url).path;
  }

  if (Array.isArray(errorContext.tags)) {
    ctx.tags = errorContext.tags;
  }

  return ctx;
}

/**
 * Captures an error passed to Nitro's `error` hook and sends it to Sentry, unless the `shouldHandleError` option of
 * `nitroIntegration` skips it.
 */
export async function captureNitroRequestError(
  error: unknown,
  errorContext?: NitroCapturedErrorContext,
): Promise<void> {
  const shouldHandleError =
    getClient()?.getIntegrationByName<NitroIntegration>(INTEGRATION_NAME)?.getShouldHandleError?.() ??
    defaultShouldHandleError;

  if (shouldHandleError === false || !shouldHandleError(error, errorContext ?? {})) {
    return;
  }

  // Nitro wraps errors thrown in handlers in an `HTTPError`, so an error the SDK already captured (for example in a
  // task) would be reported a second time through the wrapper.
  if (isH3HTTPError(error) && isAlreadyCaptured(error.cause)) {
    return;
  }

  captureException(error, {
    captureContext: { contexts: { nitro: extractErrorContext(errorContext) } },
    mechanism: { handled: false, type: 'auto.function.nitro.captureErrorHook' },
  });

  await flushIfServerless();
}

/**
 * Captures an error thrown by a Nitro task and sends it to Sentry.
 */
export async function captureNitroTaskError(error: unknown, taskName: string): Promise<void> {
  captureException(error, {
    captureContext: { contexts: { nitro: { task: taskName } } },
    mechanism: { handled: false, type: 'auto.function.nitro.task' },
  });

  await flushIfServerless();
}
