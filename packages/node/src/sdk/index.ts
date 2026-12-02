import type { Integration, Options } from '@sentry/core';
import {
  _INTERNAL_captureOptionsSetByUser,
  applySdkMetadata,
  consoleSandbox,
  conversationIdIntegration,
  debug,
  dedupeIntegration,
  envToBool,
  eventFiltersIntegration,
  functionToStringIntegration,
  getCurrentScope,
  getIntegrationsToSetup,
  hasSpansEnabled,
  linkedErrorsIntegration,
  propagationContextFromHeaders,
  requestDataIntegration,
  stackParserFromStackParserOptions,
  warnIfClientIsActive,
} from '@sentry/core';
import { createHash } from 'node:crypto';
import { isMainThread, parentPort } from 'node:worker_threads';
import {
  detectOrchestrionSetup,
  getErrorIntegrations,
  getTracingIntegrations,
  setGenAiRequestHashFunction,
} from '@sentry/server-utils';
import { DEBUG_BUILD } from '../debug-build';
import { awsLambdaWebIntegration } from '../integrations/awsLambdaWeb';
import { childProcessIntegration } from '../integrations/childProcess';
import { consoleIntegration } from '../integrations/console';
import { nodeContextIntegration } from '../integrations/context';
import { contextLinesIntegration } from '../integrations/contextlines';
import { httpIntegration } from '../integrations/http';
import { localVariablesIntegration } from '../integrations/local-variables';
import { modulesIntegration } from '../integrations/modules';
import { nativeNodeFetchIntegration } from '../integrations/node-fetch';
import { onUncaughtExceptionIntegration } from '../integrations/onuncaughtexception';
import { onUnhandledRejectionIntegration } from '../integrations/onunhandledrejection';
import { processSessionIntegration } from '../integrations/processSession';
import { INTEGRATION_NAME as SPOTLIGHT_INTEGRATION_NAME, spotlightIntegration } from '../integrations/spotlight';
import { systemErrorIntegration } from '../integrations/systemError';
import { workerThreadsIntegration } from '../integrations/workerThreads';
import { makeNodeTransport } from '../transports';
import type { NodeClientOptions, NodeOptions } from '../types';
import { getEntryPointType } from '../utils/entry-point';
import { getSpotlightConfig } from '../utils/spotlight';
import { defaultStackParser, getSentryRelease } from './api';
import { NodeClient } from './client';
import { initOpenTelemetry } from './initOtel';
import { setupVercelKeepAlive } from './vercel';

/**
 * Get the base default integrations shared by all Node SDK default-integration sets.
 */
function getBaseDefaultIntegrations(): Integration[] {
  return [
    // Common
    eventFiltersIntegration(),
    functionToStringIntegration(),
    linkedErrorsIntegration(),
    dedupeIntegration(),
    requestDataIntegration(),
    systemErrorIntegration(),
    conversationIdIntegration(),
    // Native Wrappers
    consoleIntegration(),
    httpIntegration(),
    nativeNodeFetchIntegration(),
    // Global Handlers
    onUncaughtExceptionIntegration(),
    onUnhandledRejectionIntegration(),
    // Event Info
    contextLinesIntegration(),
    localVariablesIntegration(),
    awsLambdaWebIntegration(),
    nodeContextIntegration(),
    childProcessIntegration(),
    workerThreadsIntegration(),
    processSessionIntegration(),
    modulesIntegration(),
    // Framework-level integrations
    ...getErrorIntegrations(),
  ];
}

/**
 * Get default integrations, excluding performance.
 */
export function getDefaultIntegrationsWithoutPerformance(): Integration[] {
  return getBaseDefaultIntegrations();
}

/** Get the default integrations for the Node SDK. */
export function getDefaultIntegrations(options: Options): Integration[] {
  return [
    ...getDefaultIntegrationsWithoutPerformance(),
    // We only add tracing-only integrations if tracing is enabled
    ...(hasSpansEnabled(options) ? getTracingIntegrations() : []),
  ];
}

/**
 * Initialize Sentry for Node.
 */
export function init(options: NodeOptions | undefined = {}): NodeClient | undefined {
  return _init(options, getDefaultIntegrations);
}

/**
 * Initialize Sentry for Node, without any integrations added by default.
 */
export function initWithoutDefaultIntegrations(options: NodeOptions | undefined = {}): NodeClient | undefined {
  return _init(options, () => []);
}

/**
 * Internal initialization function.
 */
function _init(
  userOptions: NodeOptions | undefined = {},
  getDefaultIntegrationsImpl: (options: Options) => Integration[],
): NodeClient | undefined {
  // Node re-runs `--require` preloads (though not `--import` ones) on the module loader thread it
  // spawns for `Module.register()`, which `init()` itself triggers (channel injection, the ESM
  // loader hook). So a `--require`d instrument file re-enters `init()` there, on a thread that
  // never runs app code. It is recognizable as the only thread without a `parentPort`:
  // user-created workers always have one and are legitimately instrumented.
  if (!isMainThread && !parentPort) {
    return undefined;
  }

  if (getEntryPointType() === 'require') {
    consoleSandbox(() => {
      // eslint-disable-next-line no-console
      console.warn(
        '[Sentry] Initializing the SDK via the Node `--require` flag is no longer supported, because Node re-runs `--require` preloads on its module loader thread. Use `--import` instead: `node --import ./instrument.js app.js`',
      );
    });
  }

  const options = _INTERNAL_captureOptionsSetByUser(userOptions);
  applySdkMetadata(options, 'node');
  setGenAiRequestHashFunction(input => createHash('sha256').update(input).digest('hex'));

  // Enable debug logging before the client is created, so failure modes during setup (e.g. the
  // channel-injection registration finding no available Node hook API, or dep-resolution errors)
  // actually surface. `getClientOptions` resolves `debug` the same way for the client; resolving it
  // here as well keeps the two in agreement.
  if (envToBool(options.debug ?? process.env.SENTRY_DEBUG)) {
    if (DEBUG_BUILD) {
      debug.enable();
    } else {
      // use `console.warn` rather than `debug.warn` since non-debug bundles have all `debug.x` statements stripped
      consoleSandbox(() => {
        // eslint-disable-next-line no-console
        console.warn('[Sentry] Cannot initialize SDK with `debug` option using a non-debug bundle.');
      });
    }
  }

  // Resolve the tracing-affecting options (e.g. `SENTRY_TRACES_SAMPLE_RATE`) up front so that
  // default-integration selection sees the final values. Without this, enabling tracing purely via
  // env would leave `hasSpansEnabled` false at this point and skip the performance integrations.
  // `getClientOptions` resolves the remaining options later.
  const optionsWithResolvedTracing = {
    ...options,
    tracesSampleRate: getTracesSampleRate(options.tracesSampleRate),
  };

  // Only use Node SDK defaults if none provided.
  const defaultIntegrations = options.defaultIntegrations ?? getDefaultIntegrationsImpl(optionsWithResolvedTracing);

  const clientOptions = getClientOptions({ ...options, defaultIntegrations }, getDefaultIntegrationsImpl);

  warnIfClientIsActive();

  const scope = getCurrentScope();
  scope.update(clientOptions.initialScope);

  if (clientOptions.spotlight && !clientOptions.integrations.some(({ name }) => name === SPOTLIGHT_INTEGRATION_NAME)) {
    clientOptions.integrations.push(
      spotlightIntegration({
        sidecarUrl: typeof clientOptions.spotlight === 'string' ? clientOptions.spotlight : undefined,
      }),
    );
  }

  const client = new NodeClient(clientOptions);
  // The client is on the current scope, from where it generally is inherited
  getCurrentScope().setClient(client);

  client.init();

  /*! rollup-include-cjs-only */
  debug.log(`SDK initialized from CommonJS`);
  /*! rollup-include-cjs-only-end */
  /*! rollup-include-esm-only */
  debug.log(`SDK initialized from ESM`);
  /*! rollup-include-esm-only-end */

  client.startClientReportTracking();

  updateScopeFromEnvVariables();

  if (process.env.VERCEL) {
    setupVercelKeepAlive(client);
  }

  // Add Node SDK specific OpenTelemetry setup. `setupEventContextTrace` reads the active span from the
  // OpenTelemetry context, so it only belongs here: without a Sentry tracer provider a foreign OTel
  // span could otherwise override the Sentry trace on error events.
  if (clientOptions.enableOpenTelemetrySetup) {
    initOpenTelemetry(client);
  }

  // Warn about missing or doubled channel injection. Runs after the client
  // is created so the debug logger is enabled and the warning is emitted.
  detectOrchestrionSetup();

  return client;
}

function getClientOptions(
  options: NodeOptions,
  getDefaultIntegrationsImpl: (options: Options) => Integration[],
): NodeClientOptions {
  const release = getRelease(options.release);

  const spotlight = getSpotlightConfig(options.spotlight);

  const tracesSampleRate = getTracesSampleRate(options.tracesSampleRate);
  const traceLifecycle = getTraceLifecycle(options.traceLifecycle);

  const mergedOptions = {
    ...options,
    dsn: options.dsn ?? process.env.SENTRY_DSN,
    environment: options.environment ?? process.env.SENTRY_ENVIRONMENT,
    sendClientReports: options.sendClientReports ?? true,
    transport: options.transport ?? makeNodeTransport,
    stackParser: stackParserFromStackParserOptions(options.stackParser || defaultStackParser),
    release,
    tracesSampleRate,
    spotlight,
    traceLifecycle,
    // Most Node-based SDKs default to running without a Sentry OpenTelemetry tracer provider. SDKs
    // that need OTel spans surfaced in Sentry (nextjs, sveltekit) opt back in by passing `true`.
    enableOpenTelemetrySetup: options.enableOpenTelemetrySetup ?? false,
    debug: envToBool(options.debug ?? process.env.SENTRY_DEBUG),
  };

  const integrations = options.integrations;
  const defaultIntegrations = options.defaultIntegrations ?? getDefaultIntegrationsImpl(mergedOptions);

  const resolvedIntegrations = getIntegrationsToSetup({
    defaultIntegrations,
    integrations,
  });

  return {
    ...mergedOptions,
    integrations: resolvedIntegrations,
  };
}

function getRelease(release: NodeOptions['release']): string | undefined {
  if (release !== undefined) {
    return release;
  }

  const detectedRelease = getSentryRelease();
  if (detectedRelease !== undefined) {
    return detectedRelease;
  }

  return undefined;
}

function getTracesSampleRate(tracesSampleRate: NodeOptions['tracesSampleRate']): number | undefined {
  if (tracesSampleRate !== undefined) {
    return tracesSampleRate;
  }

  const sampleRateFromEnv = process.env.SENTRY_TRACES_SAMPLE_RATE;
  if (!sampleRateFromEnv) {
    return undefined;
  }

  const parsed = parseFloat(sampleRateFromEnv);
  return isFinite(parsed) ? parsed : undefined;
}

function getTraceLifecycle(traceLifecycle: NodeOptions['traceLifecycle']): 'stream' | 'static' {
  if (traceLifecycle !== undefined) {
    return traceLifecycle;
  }

  const lifecycleFromEnv = process.env.SENTRY_TRACE_LIFECYCLE;

  if (lifecycleFromEnv === 'stream' || lifecycleFromEnv === 'static') {
    return lifecycleFromEnv;
  }

  return 'stream';
}

/**
 * Update scope and propagation context based on environmental variables.
 *
 * See https://github.com/getsentry/rfcs/blob/main/text/0071-continue-trace-over-process-boundaries.md
 * for more details.
 */
function updateScopeFromEnvVariables(): void {
  if (envToBool(process.env.SENTRY_USE_ENVIRONMENT) !== false) {
    const sentryTraceEnv = process.env.SENTRY_TRACE;
    const baggageEnv = process.env.SENTRY_BAGGAGE;
    const propagationContext = propagationContextFromHeaders(sentryTraceEnv, baggageEnv);
    getCurrentScope().setPropagationContext(propagationContext);
  }
}
