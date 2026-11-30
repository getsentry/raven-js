import type { Integration } from '@sentry/core';
import { debug, getCurrentScope, isClientClosed, safeCallback, setCurrentClient } from '@sentry/core';
import {
  consoleIntegration,
  conversationIdIntegration,
  dedupeIntegration,
  eventFiltersIntegration,
  functionToStringIntegration,
  getIntegrationsToSetup,
  GLOBAL_OBJ,
  initAndBind,
  linkedErrorsIntegration,
  requestDataIntegration,
  stackParserFromStackParserOptions,
} from '@sentry/core';
import type { CloudflareClientOptions, CloudflareOptions } from './client';
import { CloudflareClient } from './client';
import { makeFlushLock } from './flush';
import { cacheClient, getCachedClient } from './clientCache';
import { DEBUG_BUILD } from './debug-build';
import { fetchIntegration } from './integrations/fetch';
import { httpServerIntegration } from './integrations/httpServer';
import { INTEGRATION_NAME as SPOTLIGHT_INTEGRATION_NAME, spotlightIntegration } from './integrations/spotlight';
import { makeCloudflareTransport } from './transport';
import { defaultStackParser } from './vendor/stacktrace';

/**
 * Instantiate the channel-subscriber factories the `@sentry/cloudflare/vite`
 * plugin registered on the global marker. The plugin splices a small snippet
 * into each instrumented module that `.set`s its factory here (keyed by module
 * name), so the marker holds one factory per package actually bundled.
 *
 * The marker is read directly instead of importing the factories, so a worker
 * built without the plugin — where the channels never fire — ships none of this
 * code.
 */
function getRegisteredChannelIntegrations(): Integration[] {
  const registered = GLOBAL_OBJ.__SENTRY_ORCHESTRION__?.integrations;

  return registered ? [...registered.values()].map(factory => factory()) : [];
}

/**
 * Get the default integrations for the Cloudflare SDK.
 * These also work on Workers-compatible runtimes without the `nodejs_compat` compatibility flag.
 */
export function getDefaultIntegrations(options: CloudflareOptions): Integration[] {
  return [
    // The Dedupe integration should not be used in workflows because we want to
    // capture all step failures, even if they are the same error.
    ...(options.enableDedupe === false ? [] : [dedupeIntegration()]),
    eventFiltersIntegration(),
    functionToStringIntegration(),
    conversationIdIntegration(),
    linkedErrorsIntegration(),
    fetchIntegration(),
    httpServerIntegration(),
    requestDataIntegration(),
    consoleIntegration(),
    // The orchestrion diagnostics-channel subscribers (mysql, pg, …). The
    // `@sentry/cloudflare/vite` plugin injects the channels at build time and,
    // next to each, a snippet that registers the matching subscriber factory on
    // the global marker. Read from there instead of importing them so bundles
    // built without the plugin — where the channels would never fire — don't
    // ship the code.
    ...getRegisteredChannelIntegrations(),
  ];
}

/**
 * Initializes the Cloudflare SDK without setting up an OpenTelemetry tracer provider.
 *
 * Kept separate from `sdk.ts` so `@sentry/cloudflare/request` can load without Node.js-only
 * dependencies on runtimes such as Shopify Oxygen.
 *
 * The client is cached and reused across invocations within the same isolate,
 * unless `cacheClient: false` is passed. This avoids the
 * per-invocation cost of constructing a new client, and it is what makes
 * Durable Object telemetry reliable: a per-invocation client is disposed at
 * the end of the handler, and in a Durable Object there is no `waitUntil`
 * boundary that reliably extends execution, so spans/events that end after
 * disposal would otherwise be lost.
 */
export function initBaseSdk(options: CloudflareOptions): CloudflareClient | undefined {
  // The wrappers call this inside the user's handlers and Durable Object constructors, so a setup
  // that throws (e.g. in a custom transport or integration) must not fail them.
  try {
    return setupClient(options);
  } catch (error) {
    DEBUG_BUILD && debug.error('[Sentry] Failed to initialize the SDK, continuing without Sentry:', error);
    // A client whose setup did not complete can miss integrations, so it must not send events.
    getCurrentScope().setClient(undefined);
    return undefined;
  }
}

function setupClient(options: CloudflareOptions): CloudflareClient {
  const cached = getCachedClient();
  // oxlint-disable-next-line typescript/no-deprecated
  const cacheEnabled = options.cacheClient !== false;

  // A closed client drops all data. `close()` marks the client before it
  // flushes, so this also skips a client that is still closing.
  if (cacheEnabled && cached && !isClientClosed(cached)) {
    if (DEBUG_BUILD && cached.getOptions().dsn !== options.dsn) {
      debug.warn(
        '[Sentry] init() was called with a different DSN than the cached client of this isolate; the cached client keeps its DSN. Pass `cacheClient: false` for per-invocation options.',
      );
    }
    getCurrentScope().update(options.initialScope);
    setCurrentClient(cached);
    return cached;
  }

  // `false` or a custom list turns off the SDK defaults, late-loaded ones
  // included, unless an SDK built the list from the defaults.
  const usesSdkDefaults = options.defaultIntegrations === undefined || !!options._extendsDefaultIntegrations;
  if (options.defaultIntegrations === undefined) {
    options.defaultIntegrations = getDefaultIntegrations(options);
  }

  // A cached client outlives any single invocation, so binding it to one
  // invocation's flush lock would make later flushes wait on that invocation's
  // waitUntil work forever. Eager delivery replaces the flush lock's purpose.
  const invocationContext = options.ctx;
  const flushLock = !cacheEnabled && invocationContext ? makeFlushLock(invocationContext) : undefined;
  delete options.ctx;

  const clientOptions: CloudflareClientOptions = {
    ...options,
    // oxlint-disable-next-line typescript/no-deprecated
    cacheClient: cacheEnabled,
    stackParser: stackParserFromStackParserOptions(options.stackParser || defaultStackParser),
    integrations: getIntegrationsToSetup(options),
    transport: options.transport || makeCloudflareTransport,
    flushLock,
  };

  /*! rollup-include-development-only */
  if (options.spotlight && !clientOptions.integrations.some(({ name }) => name === SPOTLIGHT_INTEGRATION_NAME)) {
    clientOptions.integrations.push(
      spotlightIntegration({
        sidecarUrl: typeof options.spotlight === 'string' ? options.spotlight : undefined,
      }),
    );
  }
  /*! rollup-include-development-only-end */

  if (!cacheEnabled) {
    // `cacheClient: false` asks for a new client on each call, so replacing
    // the bound client is expected here and must not warn.
    getCurrentScope().setClient(undefined);
  }

  const client = initAndBind(CloudflareClient, clientOptions) as CloudflareClient;

  if (cacheEnabled && client) {
    cacheClient(client);
  }

  // An instrumented module that first evaluates AFTER this init (e.g. a driver
  // lazily required on first use) stores its subscriber factory on the global
  // marker too late for the default-integrations snapshot above. Its injected
  // snippet emits this event right after storing the factory, so install the
  // integration on the live client here, with the same rules as the defaults.
  // `addIntegration` dedupes by integration name, so an integration the user
  // configured stays in place.
  const userIntegrations = options.integrations;
  client.on('orchestrion.module-injected', moduleName => {
    const factory = GLOBAL_OBJ.__SENTRY_ORCHESTRION__?.integrations?.get(moduleName);
    if (!usesSdkDefaults || !factory) {
      return;
    }

    const integration = factory();
    if (typeof userIntegrations !== 'function') {
      client.addIntegration(integration);
      return;
    }

    // Pass the late default through the user's `integrations` function, so a
    // filter that removed it at init removes it here too. This calls the
    // function again, once for each late module. If the function throws, skip
    // the integration, so the module load that emitted the event still works.
    const kept = safeCallback(
      DEBUG_BUILD ? 'Error in the `integrations` function, skipping a late-loaded integration:' : '',
      () =>
        getIntegrationsToSetup({ defaultIntegrations: [integration], integrations: userIntegrations }).find(
          ({ name }) => name === integration.name,
        ),
      () => undefined,
    );
    if (kept) {
      client.addIntegration(kept);
    }
  });

  return client;
}
