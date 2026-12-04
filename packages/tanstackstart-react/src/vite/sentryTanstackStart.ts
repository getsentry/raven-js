import type { BuildTimeOptionsBase, ReactComponentAnnotationOptions } from '@sentry/core';
import { resolveSourceMapsFeatures, warnOnConflictingSourceMapOptions } from '@sentry/core';
import { sentryOrchestrionPlugin } from '@sentry/server-utils/orchestrion/vite';
import type { Plugin } from 'vite';
import { makeTransformPlugin } from './autoInstrumentMiddleware';
import { makeComposeNitroServiceSourceMapsPlugin, makeEnableNitroSourceMapsPlugin } from './nitroSourceMaps';
import { getRuntimeRelease } from './release';
import { makeRoutePatternPlugin } from './routePatterns';
import { makeServerInstrumentationPlugin } from './serverInstrumentation';
import { createSourceMapState, makeAddSentryVitePlugin, makeEnableSourceMapsVitePlugin } from './sourceMaps';
import type { TunnelRouteOptions } from './tunnelRoute';
import { makeServerEntryTunnelPlugin, makeTunnelBasePathPlugin, makeTunnelRoutePlugin } from './tunnelRoute';

let showedDeprecatedTunnelRouteWarning = false;

/**
 * Build-time options for the Sentry TanStack Start SDK.
 */
export interface SentryTanstackStartOptions extends BuildTimeOptionsBase {
  /**
   * If this flag is `true`, the Sentry plugins will automatically instrument TanStack Start middlewares.
   *
   * This wraps global middlewares (`requestMiddleware` and `functionMiddleware`) in `createStart()` with Sentry
   * instrumentation to capture performance data.
   *
   * Set to `false` to disable automatic middleware instrumentation if you prefer to wrap middlewares manually
   * using `wrapMiddlewaresWithSentry`.
   *
   * @default true
   */
  autoInstrumentMiddleware?: boolean;

  /**
   * Options related to react component name annotations.
   * Disabled by default, unless a value is set for this option.
   * When enabled, your app's DOM will automatically be annotated during build-time with their respective component names.
   * This will unlock the capability to search for Replays in Sentry by component name, as well as see component names in breadcrumbs and performance monitoring.
   * Please note that this feature is not currently supported by the esbuild bundler plugins, and will only annotate React components
   */
  reactComponentAnnotation?: ReactComponentAnnotationOptions;

  /**
   * Configures a framework-managed same-origin tunnel route for Sentry envelopes.
   *
   * The server entry answers the tunnel before Start's request middleware and routing, and the resulting path is
   * applied as the default `tunnel` option on the client.
   *
   * You can pass:
   * - `true` to serve the path derived from the DSN, the same one `Sentry.init({ tunnel: true })` uses.
   * - `'/custom-path'` to use a fixed static route path.
   * - `{ allowedDsns, path }` for full control. The DSN of the active server Sentry client is always allowed too.
   *
   * If you also pass `tunnel` to `Sentry.init()`, that explicit runtime option wins and a warning is emitted because
   * the managed tunnel route is being bypassed.
   *
   * @deprecated Set `tunnel: true` in the browser `Sentry.init` and add `serveTunnelIntegration()` to the server
   * `Sentry.init` instead.
   */
  tunnelRoute?: TunnelRouteOptions;
}

/**
 * Vite plugins for the Sentry TanStack Start SDK.
 *
 * @example
 * ```typescript
 * // vite.config.ts
 * import { defineConfig } from 'vite';
 * import { sentryTanstackStart } from '@sentry/tanstackstart-react/vite';
 * import { tanstackStart } from '@tanstack/react-start/plugin/vite';
 *
 * export default defineConfig({
 *   plugins: [
 *     tanstackStart(),
 *     sentryTanstackStart({
 *       org: 'your-org',
 *       project: 'your-project',
 *     }),
 *   ],
 * });
 * ```
 *
 * @param options - Options to configure the Sentry Vite plugins
 * @returns An array of Vite plugins
 */
export function sentryTanstackStart(options: SentryTanstackStartOptions = {}): Plugin[] {
  // oxlint-disable-next-line typescript/no-deprecated -- reads the deprecated option to keep it working
  const { tunnelRoute } = options;
  if (tunnelRoute !== undefined && !showedDeprecatedTunnelRouteWarning) {
    showedDeprecatedTunnelRouteWarning = true;
    console.warn(
      '[@sentry/tanstackstart-react] The `tunnelRoute` option is deprecated. Set `tunnel: true` in the browser `Sentry.init` and add `serveTunnelIntegration()` to the server `Sentry.init` instead.',
    );
  }

  const isDevelopment = process.env.NODE_ENV === 'development';
  const release = isDevelopment ? undefined : getRuntimeRelease(options);

  const tunnelBasePath = makeTunnelBasePathPlugin();
  const plugins: Plugin[] = [
    makeRoutePatternPlugin(),
    tunnelBasePath.plugin,
    makeServerEntryTunnelPlugin(tunnelRoute, tunnelBasePath.getBasePath, release),
  ];

  if (tunnelRoute) {
    plugins.push(makeTunnelRoutePlugin(tunnelRoute, options.debug));
  }

  // Also in development, so that the dev server gives the same spans and attributes as a build.
  const transformPlugin = makeTransformPlugin(options);

  // only add build-time plugins in production builds
  if (isDevelopment) {
    return transformPlugin ? [...plugins, transformPlugin] : plugins;
  }

  // The bundler plugin does not get `sourcemaps.deleteSourcemapsAfterUpload`.
  warnOnConflictingSourceMapOptions(options.sourcemaps);

  plugins.push(makeServerInstrumentationPlugin({ debug: options.debug, release }));

  // Runs the orchestrion code transform over the server bundle so instrumented DB drivers get
  // `diagnostics_channel` publishers injected. Production-only: it force-bundles the instrumented
  // (CommonJS) deps via `ssr.noExternal`, which the `vite dev` SSR module runner can't evaluate.
  plugins.push(sentryOrchestrionPlugin({ buildTimeInstrumentation: options.buildTimeInstrumentation }));

  // The bundler plugin decides on the source map setting in its own `config` hook, so the plugins that enable source
  // maps come first.
  const sourceMapState = createSourceMapState();
  const { injectDebugIds, upload } = resolveSourceMapsFeatures(options.sourcemaps);
  // Sentry turns source maps on to upload them, or when `sourcemaps.delete: false` keeps them for a manual upload.
  if (upload || (options.sourcemaps?.delete === false && injectDebugIds)) {
    plugins.push(
      ...makeEnableSourceMapsVitePlugin(options, sourceMapState),
      makeEnableNitroSourceMapsPlugin(options, sourceMapState),
    );
  }

  // The server entry hands the release to the SDK at runtime, so it changes no content hash of the startup chunks.
  const bundlerPluginOptions = release
    ? { ...options, release: { ...options.release, name: release, inject: false } }
    : options;
  plugins.push(
    ...makeAddSentryVitePlugin(bundlerPluginOptions, sourceMapState),
    makeComposeNitroServiceSourceMapsPlugin(),
  );

  if (transformPlugin) {
    plugins.push(transformPlugin);
  }

  return plugins;
}
