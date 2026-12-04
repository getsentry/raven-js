import { createHash } from 'node:crypto';
import type { Client, Integration, Options, StackParser } from '@sentry/core';
import type { ServerRuntimeClientOptions } from '@sentry/core/server';
import {
  _INTERNAL_captureOptionsSetByUser,
  consoleIntegration,
  conversationIdIntegration,
  createStackParser,
  dedupeIntegration,
  eventFiltersIntegration,
  functionToStringIntegration,
  getIntegrationsToSetup,
  hasSpansEnabled,
  initAndBind,
  linkedErrorsIntegration,
  requestDataIntegration,
  stackParserFromStackParserOptions,
} from '@sentry/core';
import {
  createGetModuleFromFilename,
  detectOrchestrionSetup,
  getTracingIntegrations,
  getErrorIntegrations,
  setGenAiRequestHashFunction,
} from '@sentry/server-utils';
import { DenoClient } from './client';
import { nodeStackLineParser } from '@sentry/core/server';
import { breadcrumbsIntegration } from './integrations/breadcrumbs';
import { denoContextIntegration } from './integrations/context';
import { contextLinesIntegration } from './integrations/contextlines';
import { denoServeIntegration } from './integrations/deno-serve';
import { fetchIntegration } from './integrations/fetch';
import { denoHttpIntegration } from './integrations/http';
import { globalHandlersIntegration } from './integrations/globalhandlers';
import { modulesIntegration } from './integrations/modules';
import { normalizePathsIntegration } from './integrations/normalizepaths';
import { setupOpenTelemetryTracer } from './opentelemetry/tracer';
import { makeFetchTransport } from './transports';
import type { DenoOptions } from './types';

/** Get the default integrations for the Deno SDK, excluding performance integrations. */
export function getDefaultIntegrationsWithoutPerformance(): Integration[] {
  // We return a copy of the defaultIntegrations here to avoid mutating this
  return [
    // Common
    eventFiltersIntegration(),
    requestDataIntegration(),
    functionToStringIntegration(),
    linkedErrorsIntegration(),
    dedupeIntegration(),
    conversationIdIntegration(),
    // Deno Specific
    breadcrumbsIntegration(),
    consoleIntegration(),
    denoContextIntegration(),
    denoServeIntegration(),
    fetchIntegration(),
    denoHttpIntegration(),
    contextLinesIntegration(),
    modulesIntegration(),
    normalizePathsIntegration(),
    globalHandlersIntegration(),
    // server-utils integrations
    ...getErrorIntegrations(),
  ];
}

/** Get the default integrations for the Deno SDK. */
export function getDefaultIntegrations(options: Options): Integration[] {
  return [...getDefaultIntegrationsWithoutPerformance(), ...(hasSpansEnabled(options) ? getTracingIntegrations() : [])];
}

const defaultStackParser: StackParser = createStackParser(nodeStackLineParser(createGetModuleFromFilename()));

/**
 * The Sentry Deno SDK Client.
 *
 * To use this SDK, call the {@link init} function as early as possible in the
 * main entry module. To set context information or send manual events, use the
 * provided methods.
 *
 * @example
 * ```
 *
 * import { init } from 'npm:@sentry/deno';
 *
 * init({
 *   dsn: '__DSN__',
 *   // ...
 * });
 * ```
 *
 * @example
 * ```
 *
 * import { addBreadcrumb } from 'npm:@sentry/deno';
 * addBreadcrumb({
 *   message: 'My Breadcrumb',
 *   // ...
 * });
 * ```
 *
 * @example
 * ```
 *
 * import * as Sentry from 'npm:@sentry/deno';
 * Sentry.captureMessage('Hello, world!');
 * Sentry.captureException(new Error('Good bye'));
 * Sentry.captureEvent({
 *   message: 'Manual',
 *   stacktrace: [
 *     // ...
 *   ],
 * });
 * ```
 *
 * @see {@link DenoOptions} for documentation on configuration options.
 */
export function init(options: DenoOptions = {}): Client {
  return _init(options, getDefaultIntegrations);
}

/**
 * Initialize Sentry for Deno, without any integrations added by default.
 */
export function initWithoutDefaultIntegrations(options: DenoOptions = {}): Client {
  return _init(options, () => []);
}

function _init(userOptions: DenoOptions, getDefaultIntegrationsImpl: (options: Options) => Integration[]): Client {
  const options = _INTERNAL_captureOptionsSetByUser(userOptions);
  setGenAiRequestHashFunction(input => createHash('sha256').update(input).digest('hex'));

  // Computed into a local rather than written back onto `options`: the default set
  // depends on the tracing options, so caching it on the caller's object would pin the
  // result of the first `init` for any reused options object.
  const defaultIntegrations = options.defaultIntegrations ?? getDefaultIntegrationsImpl(options);

  const clientOptions: ServerRuntimeClientOptions = {
    ...options,
    sendClientReports: options.sendClientReports ?? true,
    stackParser: stackParserFromStackParserOptions(options.stackParser || defaultStackParser),
    integrations: getIntegrationsToSetup({ integrations: options.integrations, defaultIntegrations }),
    transport: options.transport || makeFetchTransport,
  };

  const client = initAndBind(DenoClient, clientOptions) as DenoClient;
  client.startClientReportTracking();

  // Set up OpenTelemetry compatibility to capture spans from libraries using @opentelemetry/api
  // Note: This is separate from Deno's native OTEL support and doesn't capture auto-instrumented spans
  // TODO(v12): Default this to `false` (opt-in, like Cloudflare). Defaulting to `true` was an oversight from #17445,
  // not a deliberate choice, but flipping it is a breaking change.
  if (options.enableOpenTelemetrySetup ?? true) {
    setupOpenTelemetryTracer();
  }

  // After client creation, so the debug logger is enabled.
  detectOrchestrionSetup();

  return client;
}
