/* oxlint-disable max-lines */
import { getInstalledModules } from '@sentry/bundler-plugins/loader-utils';
import { stringifyForCodeInjection } from '@sentry/core';
import {
  BUNDLE_SAFE_INSTRUMENTED_PACKAGES,
  filterInstrumentedExternals,
  ORCHESTRION_RUNTIME_EXTERNAL_PACKAGES,
} from '../diagnosticsChannelInjection';
import { getBuildLogger } from '../buildLogger';
import { handleRunAfterProductionCompile } from '../handleRunAfterProductionCompile';
import type { RouteManifest } from '../manifest/types';
import { getDeleteSourceMapsOption, sentryEnablesSourceMaps } from '../sourceMapOptions';
import { constructTurbopackConfig } from '../turbopack';
import type { NextConfigObject, SentryBuildOptions, TurbopackOptions } from '../types';
import { detectActiveBundler, supportsProductionCompileHook, supportsTurbopackRuleCondition } from '../util';
import { constructWebpackConfigFunction, getTreeshakeDefines } from '../webpack';
import { DEFAULT_SERVER_EXTERNAL_PACKAGES } from './constants';
import type { VercelCronsConfigResult } from './getFinalConfigObjectUtils';

const UNSUPPORTED_TURBOPACK_WARNING_SHOWN = '__SENTRY_UNSUPPORTED_TURBOPACK_WARNING_SHOWN__';

/**
 * Information about the active bundler and feature support based on Next.js version.
 */
export type BundlerInfo = {
  isTurbopack: boolean;
  isWebpack: boolean;
  isTurbopackSupported: boolean;
};

/**
 * Detects which bundler is active (webpack vs turbopack) and whether turbopack features are supported.
 */
export function getBundlerInfo(nextJsVersion: string | undefined): BundlerInfo {
  const activeBundler = detectActiveBundler();
  const isTurbopack = activeBundler === 'turbopack';
  const isWebpack = activeBundler === 'webpack';
  const isTurbopackSupported = supportsProductionCompileHook(nextJsVersion ?? '');

  return { isTurbopack, isWebpack, isTurbopackSupported };
}

/**
 * Warns if turbopack is in use but the detected Next.js version is unsupported.
 */
export function maybeWarnAboutUnsupportedTurbopack(
  nextJsVersion: string | undefined,
  bundlerInfo: BundlerInfo,
  silent?: boolean,
): void {
  // Warn if using turbopack with an unsupported Next.js version
  if (
    !bundlerInfo.isTurbopackSupported &&
    bundlerInfo.isTurbopack &&
    !silent &&
    process.env[UNSUPPORTED_TURBOPACK_WARNING_SHOWN] !== '1'
  ) {
    // Next.js may evaluate its config in child processes, which inherit this state from their parent.
    process.env[UNSUPPORTED_TURBOPACK_WARNING_SHOWN] = '1';
    getBuildLogger(silent).warn(
      `[@sentry/nextjs] WARNING: You are using the Sentry SDK with Turbopack. The Sentry SDK is compatible with Turbopack on Next.js version 15.4.1 or later. You are currently on ${nextJsVersion}. Please upgrade to a newer Next.js version to use the Sentry SDK with Turbopack.`,
    );
  }
}

/**
 * Warns if `moduleMetadata` is set on a Turbopack build, where it currently has no effect.
 *
 * The Turbopack metadata loader only injects `applicationKey`; arbitrary `moduleMetadata` is
 * webpack-only for now. Without this warning the option would be a silent no-op on Next.js 16+,
 * where Turbopack is the default.
 */
export function maybeWarnAboutTurbopackModuleMetadata(
  userSentryOptions: SentryBuildOptions,
  bundlerInfo: BundlerInfo,
): void {
  if (bundlerInfo.isTurbopack && userSentryOptions.moduleMetadata) {
    getBuildLogger(userSentryOptions.silent).warn(
      '[@sentry/nextjs] WARNING: `moduleMetadata` is currently only applied on webpack builds and has no effect on Turbopack builds. Use `applicationKey` if you need `thirdPartyErrorFilterIntegration` support, which works on both bundlers.',
    );
  }
}

/**
 * Warns if `useRunAfterProductionCompileHook` is enabled in webpack mode but the Next.js version is unsupported.
 */
export function maybeWarnAboutUnsupportedRunAfterProductionCompileHook(
  nextJsVersion: string | undefined,
  userSentryOptions: SentryBuildOptions,
  bundlerInfo: BundlerInfo,
): void {
  // Webpack case - warn if trying to use runAfterProductionCompile hook with unsupported Next.js version
  if (
    userSentryOptions.useRunAfterProductionCompileHook &&
    !supportsProductionCompileHook(nextJsVersion ?? '') &&
    bundlerInfo.isWebpack
  ) {
    getBuildLogger(userSentryOptions.silent).warn(
      '[@sentry/nextjs] The configured `useRunAfterProductionCompileHook` option is not compatible with your current Next.js version. This option is only supported on Next.js version 15.4.1 or later. Will not run source map and release management logic.',
    );
  }
}

/**
 * Constructs turbopack config when turbopack is active.
 */
export function maybeConstructTurbopackConfig(
  incomingUserNextConfigObject: NextConfigObject,
  userSentryOptions: SentryBuildOptions,
  routeManifest: RouteManifest | undefined,
  nextJsVersion: string | undefined,
  bundlerInfo: BundlerInfo,
  vercelCronsConfigResult: VercelCronsConfigResult,
  releaseName: string | undefined,
): TurbopackOptions | undefined {
  if (!bundlerInfo.isTurbopack) {
    return undefined;
  }

  // Only pass crons config if the span-based approach is enabled
  const vercelCronsConfig = vercelCronsConfigResult.strategy === 'spans' ? vercelCronsConfigResult.config : undefined;

  return constructTurbopackConfig({
    userNextConfig: incomingUserNextConfigObject,
    userSentryOptions,
    routeManifest,
    nextJsVersion,
    vercelCronsConfig,
    releaseName,
  });
}

/**
 * Resolves whether to wire up orchestrion build-time instrumentation.
 *
 * Only on when the transform can actually run: Turbopack needs rule `condition`s (Next.js 16+), and
 * webpack needs Sentry's config. Otherwise un-externalizing the bundle-safe packages would leave
 * them bundled *and* uninstrumented, so keep the feature off.
 */
export function resolveBuildTimeInstrumentationOption(
  userSentryOptions: SentryBuildOptions,
  bundlerInfo: BundlerInfo,
  nextJsVersion: string | undefined,
): boolean {
  if (userSentryOptions.buildTimeInstrumentation === false) {
    return false;
  }

  if (bundlerInfo.isTurbopack) {
    return !!nextJsVersion && supportsTurbopackRuleCondition(nextJsVersion);
  }

  return !userSentryOptions.webpack?.disableSentryConfig;
}

/**
 * Resolves whether to use the `runAfterProductionCompile` hook based on options and bundler.
 */
export function resolveUseRunAfterProductionCompileHookOption(
  userSentryOptions: SentryBuildOptions,
  bundlerInfo: BundlerInfo,
): boolean {
  // If not explicitly set, turbopack uses the runAfterProductionCompile hook (as there are no alternatives), webpack does not.
  return userSentryOptions.useRunAfterProductionCompileHook ?? (bundlerInfo.isTurbopack ? true : false);
}

/**
 * Hooks into Next.js' `compiler.runAfterProductionCompile` to run Sentry release/sourcemap handling.
 *
 * Note: this mutates `incomingUserNextConfigObject`.
 */
export function maybeSetUpRunAfterProductionCompileHook({
  incomingUserNextConfigObject,
  userSentryOptions,
  releaseName,
  nextJsVersion,
  bundlerInfo,
  turboPackConfig,
  shouldUseRunAfterProductionCompileHook,
}: {
  incomingUserNextConfigObject: NextConfigObject;
  userSentryOptions: SentryBuildOptions;
  releaseName: string | undefined;
  nextJsVersion: string | undefined;
  bundlerInfo: BundlerInfo;
  turboPackConfig: TurbopackOptions | undefined;
  shouldUseRunAfterProductionCompileHook: boolean;
}): void {
  if (!shouldUseRunAfterProductionCompileHook) {
    return;
  }

  if (!supportsProductionCompileHook(nextJsVersion ?? '')) {
    return;
  }

  if (incomingUserNextConfigObject?.compiler?.runAfterProductionCompile === undefined) {
    incomingUserNextConfigObject.compiler ??= {};

    incomingUserNextConfigObject.compiler.runAfterProductionCompile = async ({ distDir }) => {
      await handleRunAfterProductionCompile(
        {
          releaseName,
          distDir,
          buildTool: bundlerInfo.isTurbopack ? 'turbopack' : 'webpack',
          usesNativeDebugIds: bundlerInfo.isTurbopack ? turboPackConfig?.debugIds : undefined,
          sriEnabled: !!incomingUserNextConfigObject.experimental?.sri,
        },
        userSentryOptions,
      );
    };
    return;
  }

  if (typeof incomingUserNextConfigObject.compiler.runAfterProductionCompile === 'function') {
    incomingUserNextConfigObject.compiler.runAfterProductionCompile = new Proxy(
      incomingUserNextConfigObject.compiler.runAfterProductionCompile,
      {
        async apply(target, thisArg, argArray) {
          const { distDir }: { distDir: string } = argArray[0] ?? { distDir: '.next' };
          await target.apply(thisArg, argArray);
          await handleRunAfterProductionCompile(
            {
              releaseName,
              distDir,
              buildTool: bundlerInfo.isTurbopack ? 'turbopack' : 'webpack',
              usesNativeDebugIds: bundlerInfo.isTurbopack ? turboPackConfig?.debugIds : undefined,
              sriEnabled: !!incomingUserNextConfigObject.experimental?.sri,
            },
            userSentryOptions,
          );
        },
      },
    );
    return;
  }

  getBuildLogger(userSentryOptions.silent).warn(
    '[@sentry/nextjs] The configured `compiler.runAfterProductionCompile` option is not a function. Will not run source map and release management logic.',
  );
}

/**
 * For supported turbopack builds, auto-enables browser sourcemaps and defaults to deleting them after upload.
 *
 * Note: this mutates both `incomingUserNextConfigObject` and `userSentryOptions`.
 */
export function maybeEnableTurbopackSourcemaps(
  incomingUserNextConfigObject: NextConfigObject,
  userSentryOptions: SentryBuildOptions,
  bundlerInfo: BundlerInfo,
): void {
  // Enable source maps for turbopack builds
  const { isTurbopack, isTurbopackSupported } = bundlerInfo;
  if (!isTurbopackSupported || !isTurbopack || !sentryEnablesSourceMaps(userSentryOptions)) {
    return;
  }

  // Only set if not already configured by user
  if (incomingUserNextConfigObject.productionBrowserSourceMaps !== undefined) {
    return;
  }

  const logger = getBuildLogger(userSentryOptions.silent);

  if (userSentryOptions.debug) {
    logger.log('[@sentry/nextjs] Automatically enabling browser source map generation for turbopack build.');
  }
  incomingUserNextConfigObject.productionBrowserSourceMaps = true;

  // Enable source map deletion if not explicitly disabled
  if (getDeleteSourceMapsOption(userSentryOptions.sourcemaps) !== undefined) {
    return;
  }

  if (userSentryOptions.debug) {
    logger.warn(
      '[@sentry/nextjs] Source maps will be automatically deleted after being uploaded to Sentry. If you want to keep the source maps, set the `sourcemaps.deleteSourcemapsAfterUpload` option to false in `withSentryConfig()`. If you do not want to generate and upload sourcemaps at all, set the `sourcemaps.disable` option to true.',
    );
  }

  userSentryOptions.sourcemaps = {
    ...userSentryOptions.sourcemaps,
    deleteSourcemapsAfterUpload: true,
  };
}

/**
 * Returns the patch which ensures server-side auto-instrumented packages are externalized.
 */
export function getServerExternalPackagesPatch(
  incomingUserNextConfigObject: NextConfigObject,
  nextMajor: number | undefined,
  buildTimeInstrumentation = false,
): Partial<NextConfigObject> {
  // With build-time instrumentation, only bundle-safe packages leave OUR defaults (→ build-time
  // loader); everything else stays external (→ runtime module hook), including the orchestrion
  // machinery itself, which breaks when bundled.
  const mergeExternals = (userProvided: string[] | undefined): string[] => {
    const defaults = buildTimeInstrumentation
      ? filterInstrumentedExternals(DEFAULT_SERVER_EXTERNAL_PACKAGES, BUNDLE_SAFE_INSTRUMENTED_PACKAGES)
      : DEFAULT_SERVER_EXTERNAL_PACKAGES;
    return [
      ...(userProvided || []),
      ...defaults,
      ...(buildTimeInstrumentation ? ORCHESTRION_RUNTIME_EXTERNAL_PACKAGES : []),
      // Next.js resolves bundled packages without the `bun` and `deno` export conditions. When it is external, Bun and
      // Deno resolve `@sentry/nextjs` at run time and load their entry.
      ...((process.versions.bun || process.versions.deno) &&
      !incomingUserNextConfigObject.transpilePackages?.includes('@sentry/nextjs')
        ? ['@sentry/nextjs']
        : []),
    ];
  };

  if (nextMajor && nextMajor >= 15) {
    return { serverExternalPackages: mergeExternals(incomingUserNextConfigObject.serverExternalPackages) };
  }

  return {
    experimental: {
      ...incomingUserNextConfigObject.experimental,
      serverComponentsExternalPackages: mergeExternals(
        incomingUserNextConfigObject.experimental?.serverComponentsExternalPackages,
      ),
    },
  };
}

/**
 * Returns the patch for injecting Sentry's webpack config function (if enabled and applicable).
 */
export function getWebpackPatch({
  incomingUserNextConfigObject,
  userSentryOptions,
  releaseName,
  routeManifest,
  nextJsVersion,
  shouldUseRunAfterProductionCompileHook,
  bundlerInfo,
  vercelCronsConfigResult,
}: {
  incomingUserNextConfigObject: NextConfigObject;
  userSentryOptions: SentryBuildOptions;
  releaseName: string | undefined;
  routeManifest: RouteManifest | undefined;
  nextJsVersion: string | undefined;
  shouldUseRunAfterProductionCompileHook: boolean;
  bundlerInfo: BundlerInfo;
  vercelCronsConfigResult: VercelCronsConfigResult;
}): Partial<NextConfigObject> {
  if (!bundlerInfo.isWebpack || userSentryOptions.webpack?.disableSentryConfig) {
    return {};
  }

  return {
    webpack: constructWebpackConfigFunction({
      userNextConfig: incomingUserNextConfigObject,
      userSentryOptions,
      releaseName,
      routeManifest,
      nextJsVersion,
      useRunAfterProductionCompileHook: shouldUseRunAfterProductionCompileHook,
      vercelCronsConfigResult,
    }),
  };
}

/**
 * Applies the `bundleSizeOptimizations` flags to Turbopack builds through `compiler.define`.
 *
 * Note: this mutates `incomingUserNextConfigObject`.
 */
export function maybeSetTurbopackTreeshakeDefines(
  incomingUserNextConfigObject: NextConfigObject,
  userSentryOptions: SentryBuildOptions,
  bundlerInfo: BundlerInfo,
): void {
  if (!bundlerInfo.isTurbopackSupported || !bundlerInfo.isTurbopack) {
    return;
  }

  const defines = getTreeshakeDefines(userSentryOptions);
  if (Object.keys(defines).length === 0) {
    return;
  }

  incomingUserNextConfigObject.compiler = {
    ...incomingUserNextConfigObject.compiler,
    define: {
      // Must stay booleans: Turbopack injects string values as string literals, so `'false'` would be truthy.
      ...defines,
      ...incomingUserNextConfigObject.compiler?.define,
    },
  };
}

/**
 * Returns the patch that replaces the `__SENTRY_SERVER_MODULES__` placeholder in Turbopack server builds through
 * `compiler.defineServer`, like the Sentry webpack plugin does for webpack builds.
 */
export function getTurbopackServerModulesPatch(
  incomingUserNextConfigObject: NextConfigObject,
  bundlerInfo: BundlerInfo,
): Partial<NextConfigObject> {
  if (!bundlerInfo.isTurbopackSupported || !bundlerInfo.isTurbopack) {
    return {};
  }

  const serverModules = getInstalledModules(process.cwd());
  if (Object.keys(serverModules).length === 0) {
    return {};
  }

  return {
    compiler: {
      ...incomingUserNextConfigObject.compiler,
      defineServer: {
        // Next.js only accepts strings here, so the SDK gets the versions as JSON.
        __SENTRY_SERVER_MODULES__: stringifyForCodeInjection(serverModules),
        ...incomingUserNextConfigObject.compiler?.defineServer,
      },
    },
  };
}

/**
 * Returns the patch for adding turbopack config (if enabled and supported).
 */
export function getTurbopackPatch(
  bundlerInfo: BundlerInfo,
  turboPackConfig: TurbopackOptions | undefined,
): Partial<NextConfigObject> {
  if (!bundlerInfo.isTurbopackSupported || !bundlerInfo.isTurbopack) {
    return {};
  }

  return { turbopack: turboPackConfig };
}
