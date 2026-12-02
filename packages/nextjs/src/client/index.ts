// import/export got a false positive, and affects most of our index barrel files
// can be removed once following issue is fixed: https://github.com/import-js/eslint-plugin-import/issues/703
/* eslint-disable import/export */
import type { BrowserTunnelOptions, Client, EventProcessor, Integration } from '@sentry/core';
import {
  applyBrowserTunnelDefaults,
  _INTERNAL_captureOptionsSetByUser,
  applySdkMetadata,
  consoleSandbox,
  getGlobalScope,
  GLOBAL_OBJ,
} from '@sentry/core';
import type { BrowserOptions } from '@sentry/react';
import { getDefaultIntegrations as getReactDefaultIntegrations, init as reactInit } from '@sentry/react';
import { DEBUG_BUILD } from '../common/debug-build';
import { devErrorSymbolicationEventProcessor } from '../common/devErrorSymbolicationEventProcessor';
import { getClientVercelEnv } from '../common/getVercelEnv';
import { isRedirectNavigationError } from '../common/nextNavigationErrorUtils';
import { getInjectedBasePath } from '../common/utils/basePath';
import { browserTracingIntegration } from './browserTracingIntegration';
import { nextjsClientStackFrameNormalizationIntegration } from './clientNormalizationIntegration';
import { getServerTimingRelease } from './release';
import { createNextRouteProvider } from './routing/routeProvider';
import { applyTunnelRouteOption } from './tunnelRoute';

export * from '@sentry/react';
export * from '../common';
export { captureUnderscoreErrorException } from '../common/pages-router-instrumentation/_error';

export { browserTracingIntegration } from './browserTracingIntegration';
export { captureRouterTransitionStart } from './routing/appRouterRoutingInstrumentation';

const globalWithInjectedValues = GLOBAL_OBJ as typeof GLOBAL_OBJ & {
  _sentryRewriteFramesAssetPrefixPath: string;
  _sentryAssetPrefix?: string;
  _sentryRelease?: string;
  _sentryNextJsVersion?: string;
  _experimentalThirdPartyOriginStackFrames?: string;
};

// Treeshakable guard to remove all code related to tracing
declare const __SENTRY_TRACING__: boolean;

/** Inits the Sentry NextJS SDK on the browser with the React SDK. */
export function init(userOptions: BrowserOptions): Client | undefined {
  const options = _INTERNAL_captureOptionsSetByUser(userOptions);

  if (!DEBUG_BUILD && options.debug) {
    consoleSandbox(() => {
      // TODO(v12): Remove the `webpack.treeshake` mention together with that option
      // eslint-disable-next-line no-console
      console.warn(
        '[@sentry/nextjs] You have enabled `debug: true`, but Sentry debug logging was removed from your bundle (likely via `bundleSizeOptimizations.excludeDebugStatements: true` or `webpack.treeshake.removeDebugLogging: true`). Set that option to `false` to see Sentry debug output.',
      );
    });
  }

  const opts = {
    environment: options.environment || process.env.SENTRY_ENVIRONMENT || getClientVercelEnv() || process.env.NODE_ENV,
    defaultIntegrations: getDefaultIntegrations(options),
    release: process.env._sentryRelease || globalWithInjectedValues._sentryRelease || getServerTimingRelease(),
    // Both route manifests are injected at build time, so route parameterization works from `init` on,
    // including for the pageload span and with tracing disabled.
    routeProvider: createNextRouteProvider(),
    ...options,
  } satisfies BrowserOptions;

  applyTunnelRouteOption(opts);
  // The managed tunnel is served under the app's `basePath` and `trailingSlash`, like every other route. Options the
  // user set win.
  const tunnelDefaults: BrowserTunnelOptions = { basePath: getInjectedBasePath() };
  if (process.env._sentryTrailingSlash) {
    tunnelDefaults.trailingSlash = true;
  }
  opts.tunnel = applyBrowserTunnelDefaults(opts.tunnel, tunnelDefaults);
  applySdkMetadata(opts, 'nextjs', ['nextjs', 'react']);
  const nextJsVersion = globalWithInjectedValues._sentryNextJsVersion;
  if (nextJsVersion) {
    opts._metadata = {
      ...opts._metadata,
      frameworks: { ...opts._metadata?.frameworks, nextjs: nextJsVersion },
    };
  }

  opts.ignoreSpans = [
    ...(opts.ignoreSpans || []),
    // we filter out segment spans for /404 pages (exact match, so a string match isn't safe)
    /^\/404$/,
  ];

  const client = reactInit(opts);

  const filterNextRedirectError: EventProcessor = (event, hint) =>
    isRedirectNavigationError(hint?.originalException) || event.exception?.values?.[0]?.value === 'NEXT_REDIRECT'
      ? null
      : event;
  filterNextRedirectError.id = 'NextRedirectErrorFilter';
  client?.addEventProcessor(filterNextRedirectError);

  if (process.env.NODE_ENV === 'development') {
    client?.addEventProcessor(devErrorSymbolicationEventProcessor);
  }

  try {
    // @ts-expect-error `process.turbopack` is a magic string that will be replaced by Next.js
    if (process.turbopack) {
      getGlobalScope().setTag('turbopack', true);
    }
  } catch {
    // Noop
    // The statement above can throw because process is not defined on the client
  }

  return client;
}

function getDefaultIntegrations(options: BrowserOptions): Integration[] {
  const customDefaultIntegrations = getReactDefaultIntegrations(options);
  // This evaluates to true unless __SENTRY_TRACING__ is text-replaced with "false",
  // in which case everything inside will get tree-shaken away
  if (typeof __SENTRY_TRACING__ === 'undefined' || __SENTRY_TRACING__) {
    customDefaultIntegrations.push(browserTracingIntegration());
  }

  // These values are injected at build time, based on the output directory specified in the build config. Though a default
  // is set there, we set it here as well, just in case something has gone wrong with the injection.
  const rewriteFramesAssetPrefixPath =
    process.env._sentryRewriteFramesAssetPrefixPath ||
    globalWithInjectedValues._sentryRewriteFramesAssetPrefixPath ||
    '';
  const assetPrefix = process.env._sentryAssetPrefix || globalWithInjectedValues._sentryAssetPrefix;
  const basePath = getInjectedBasePath();
  const experimentalThirdPartyOriginStackFrames =
    process.env._experimentalThirdPartyOriginStackFrames === 'true' ||
    globalWithInjectedValues._experimentalThirdPartyOriginStackFrames === 'true';
  customDefaultIntegrations.push(
    nextjsClientStackFrameNormalizationIntegration({
      assetPrefix,
      basePath,
      rewriteFramesAssetPrefixPath,
      experimentalThirdPartyOriginStackFrames,
    }),
  );

  return customDefaultIntegrations;
}
