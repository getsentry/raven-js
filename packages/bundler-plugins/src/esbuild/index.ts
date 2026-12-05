/* oxlint-disable max-lines */
import type { InternalOptions, SourceMapDecision, SourceMapKind } from '../core';
import {
  createSentryBuildPluginManager,
  generateReleaseInjectorCode,
  generateModuleMetadataInjectorCode,
  getDebugIdSnippet,
  createDebugIdUploadFunction,
  CodeInjection,
  addDebugIdToEmittedArtifacts,
  isJsFile,
  getSourceMapFeatures,
  getServerModulesDefinition,
} from '../core';
import { componentAnnotationRule } from '../core/component-annotation-oxc';
import { createTransformOnLoad } from '../rewriter';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { stringifyForCodeInjection } from '@sentry/core';

interface EsbuildOnResolveArgs {
  path: string;
  kind: string;
  importer?: string;
  resolveDir: string;
  pluginData?: unknown;
}

interface EsbuildOnResolveResult {
  path: string;
  sideEffects?: boolean;
  pluginName?: string;
  namespace?: string;
  suffix?: string;
  pluginData?: unknown;
}

interface EsbuildOnLoadArgs {
  path: string;
  pluginData?: unknown;
}

interface EsbuildOnLoadResult {
  loader: string;
  pluginName: string;
  contents: string;
  resolveDir?: string;
}

interface EsbuildOnEndArgs {
  metafile?: {
    outputs: Record<string, unknown>;
  };
}

type EsbuildSourceMapSetting = boolean | 'inline' | 'external' | 'linked' | 'both' | undefined;

interface EsbuildInitialOptions {
  bundle?: boolean;
  inject?: string[];
  metafile?: boolean;
  define?: Record<string, string>;
  loader?: Record<string, string>;
  write?: boolean;
  absWorkingDir?: string;
  logOverride?: Record<string, string>;
  sourcemap?: EsbuildSourceMapSetting;
  platform?: string;
}

/** Maps esbuild's `sourcemap` setting onto the plugin's source map kinds. */
function sourceMapKindFromEsbuildSetting(setting: EsbuildSourceMapSetting): SourceMapKind {
  switch (setting) {
    case undefined:
      return 'unset';
    case false:
      return 'off';
    case 'external':
      return 'hidden';
    case 'inline':
    case 'both':
      return 'inline';
    default:
      return 'visible';
  }
}

interface EsbuildPluginBuild {
  initialOptions: EsbuildInitialOptions;
  onLoad: (
    options: { filter: RegExp; namespace?: string },
    callback: (args: EsbuildOnLoadArgs) => EsbuildOnLoadResult | null | Promise<EsbuildOnLoadResult | null>,
  ) => void;
  onResolve: (
    options: { filter: RegExp },
    callback: (args: EsbuildOnResolveArgs) => EsbuildOnResolveResult | undefined,
  ) => void;
  onStart: (callback: () => void) => void;
  onEnd: (callback: (result: EsbuildOnEndArgs) => void | Promise<void>) => void;
}

function getEsbuildMajorVersion(): string | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - esbuild transpiles this for us
    const req = createRequire(import.meta.url);
    const esbuild = req('esbuild') as { version?: string };
    // esbuild hasn't released a v1 yet, so we'll return the minor version as the major version
    return esbuild.version?.split('.')[1];
  } catch {
    // do nothing, we'll just not report a version
  }

  return undefined;
}

const pluginName = 'sentry-esbuild-plugin';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sentryEsbuildPlugin(userOptions: InternalOptions = {}): any {
  const sentryBuildPluginManager = createSentryBuildPluginManager(userOptions, {
    loggerPrefix: userOptions._metaOptions?.loggerPrefixOverride ?? `[${pluginName}]`,
    buildTool: 'esbuild',
    buildToolMajorVersion: getEsbuildMajorVersion(),
  });

  const {
    logger,
    normalizedOptions: options,
    bundleSizeOptimizationReplacementValues: replacementValues,
    bundleMetadata,
    createDependencyOnBuildArtifacts,
  } = sentryBuildPluginManager;

  if (options.disable) {
    return {
      name: 'sentry-esbuild-noop-plugin',
      setup() {
        // noop plugin
      },
    };
  }

  if (process.cwd().match(/\\node_modules\\|\/node_modules\//)) {
    logger.warn('Running Sentry plugin from within a `node_modules` folder. Some features may not work.');
  }

  const { injectDebugIds, upload: uploadEnabled, stampEmittedFiles } = getSourceMapFeatures(options);
  const staticInjectionCode = new CodeInjection();

  if (options.release.inject === 'html') {
    logger.warn(
      "`release.inject: 'html'` is not supported by the esbuild plugin. Injecting the release into the startup chunks instead.",
    );
  }

  if (!options.release.inject) {
    logger.debug('Release injection disabled via `release.inject` option. Will not inject release.');
  } else if (!options.release.name) {
    logger.debug(
      'No release name provided. Will not inject release. Please set the `release.name` option to identify your release.',
    );
  } else {
    staticInjectionCode.append(
      generateReleaseInjectorCode({
        release: options.release.name,
        injectBuildInformation: options._experiments.injectBuildInformation || false,
      }),
    );
  }

  if (Object.keys(bundleMetadata).length > 0) {
    staticInjectionCode.append(generateModuleMetadataInjectorCode(bundleMetadata));
  }

  const annotation = options.reactComponentAnnotation;
  const transformOnLoad = createTransformOnLoad(
    annotation?.enabled
      ? [
          componentAnnotationRule({
            ignoredComponents: annotation.ignoredComponents,
            injectIntoHtml: annotation._experimentalInjectIntoHtml,
          }),
        ]
      : [],
    { logger, inlineMap: true },
  );

  const transformReplace = Object.keys(replacementValues).length > 0;

  // Track entry points wrapped for debug ID injection
  const debugIdWrappedPaths = new Set<string>();

  void sentryBuildPluginManager.telemetry.emitBundlerPluginExecutionSignal().catch(() => {
    // Telemetry failures are acceptable
  });

  return {
    name: pluginName,
    setup({ initialOptions, onLoad, onResolve, onStart, onEnd }: EsbuildPluginBuild) {
      // Release and/or metadata injection
      if (!staticInjectionCode.isEmpty()) {
        const virtualInjectionFilePath = path.resolve('_sentry-injection-stub');
        initialOptions.inject = initialOptions.inject || [];
        // esbuild emits injected files after an entry's directive prologue. A banner would precede
        // "use strict" and turn it into an ordinary string expression.
        initialOptions.inject.push(virtualInjectionFilePath);

        onResolve({ filter: /_sentry-injection-stub/ }, args => {
          return {
            path: args.path,
            sideEffects: true,
            pluginName,
          };
        });

        onLoad({ filter: /_sentry-injection-stub/ }, () => {
          return {
            loader: 'js',
            pluginName,
            contents: staticInjectionCode.code(),
          };
        });
      }

      // Bundle size optimizations
      if (transformReplace) {
        const replacementStringValues: Record<string, string> = {};
        Object.entries(replacementValues).forEach(([key, value]) => {
          replacementStringValues[key] = JSON.stringify(value);
        });

        initialOptions.define = { ...initialOptions.define, ...replacementStringValues };
      }

      const serverModules = sentryBuildPluginManager.getModuleVersions({
        root: initialOptions.absWorkingDir,
        isServerBuild: initialOptions.platform === 'node',
      });
      if (serverModules) {
        initialOptions.define = { ...initialOptions.define, ...getServerModulesDefinition(serverModules) };
      }

      // Debug ID injection - requires per-entry-point unique IDs
      if (injectDebugIds) {
        // `setup` runs once per context, `onStart` once per build, so a
        // rebuild wraps the entry points again.
        onStart(() => debugIdWrappedPaths.clear());

        // The proxy module re-exports `OriginalModule.default` statically so downstream bundlers can tree-shake it,
        // but esbuild warns about that access when the entry point has no default export.
        initialOptions.logOverride = { 'import-is-undefined': 'silent', ...initialOptions.logOverride };

        if (!initialOptions.bundle) {
          logger.warn(
            'The Sentry esbuild plugin only supports esbuild with `bundle: true` being set in the esbuild build options. Esbuild will probably crash now. Sorry about that. If you need to upload sourcemaps without `bundle: true`, it is recommended to use Sentry CLI instead: https://docs.sentry.io/platforms/javascript/sourcemaps/uploading/cli/',
          );
        }

        // Wrap entry points to inject debug IDs
        onResolve({ filter: /.*/ }, args => {
          if (args.kind !== 'entry-point') {
            return;
          }

          // Skip injecting debug IDs into modules specified in the esbuild `inject` option
          // since they're already part of the entry points
          if (initialOptions.inject?.includes(args.path)) {
            return;
          }

          const resolvedPath = path.isAbsolute(args.path) ? args.path : path.join(args.resolveDir, args.path);

          // Skip injecting debug IDs into paths that have already been wrapped
          if (debugIdWrappedPaths.has(resolvedPath)) {
            return;
          }
          debugIdWrappedPaths.add(resolvedPath);

          return {
            pluginName,
            path: resolvedPath,
            pluginData: {
              isDebugIdProxy: true,
              originalPath: args.path,
              originalResolveDir: args.resolveDir,
            },
            // We need to add a suffix here, otherwise esbuild will mark the entrypoint as resolved and won't traverse
            // the module tree any further down past the proxy module because we're essentially creating a dependency
            // loop back to the proxy module.
            // By setting a suffix we're telling esbuild that the entrypoint and proxy module are two different things,
            // making it re-resolve the entrypoint when it is imported from the proxy module.
            // Super confusing? Yes. Works? Apparently... Let's see.
            suffix: '?sentryDebugIdProxy=true',
          };
        });

        onLoad({ filter: /.*/ }, args => {
          if (!(args.pluginData as { isDebugIdProxy?: boolean })?.isDebugIdProxy) {
            return null;
          }

          const originalPath = (args.pluginData as { originalPath: string }).originalPath;
          const originalResolveDir = (args.pluginData as { originalResolveDir: string }).originalResolveDir;

          return {
            loader: 'js',
            pluginName,
            contents: `
              import "_sentry-debug-id-injection-stub";
              import * as OriginalModule from ${stringifyForCodeInjection(originalPath)};
              export default OriginalModule.default;
              export * from ${stringifyForCodeInjection(originalPath)};`,
            resolveDir: originalResolveDir,
          };
        });

        onResolve({ filter: /_sentry-debug-id-injection-stub/ }, args => {
          return {
            path: args.path,
            sideEffects: true,
            pluginName,
            namespace: 'sentry-debug-id-stub',
            suffix: `?sentry-module-id=${randomUUID()}`,
          };
        });

        onLoad({ filter: /_sentry-debug-id-injection-stub/, namespace: 'sentry-debug-id-stub' }, () => {
          return {
            loader: 'js',
            pluginName,
            contents: getDebugIdSnippet(randomUUID()).code(),
          };
        });
      }

      // Registered after the debug ID proxy, which loads under the path of
      // its entry point.
      if (transformOnLoad) {
        onLoad({ filter: transformOnLoad.filter, namespace: 'file' }, async args => {
          const result = await transformOnLoad.load(args.path, initialOptions.loader);
          return result ? { ...result, pluginName } : null;
        });
      }

      // With `write: false` nothing reaches the disk, so nothing can be uploaded or deleted.
      const sourceMapKind = sourceMapKindFromEsbuildSetting(initialOptions.sourcemap);
      const sourceMapDecision: SourceMapDecision =
        initialOptions.write === false
          ? { enableHidden: false, deleteAfterUpload: false }
          : sentryBuildPluginManager.sourceMaps.decide(sourceMapKind);
      if (sourceMapDecision.enableHidden) {
        initialOptions.sourcemap = 'external';
      }

      // Create release and optionally upload
      const freeGlobalDependencyOnBuildArtifacts = createDependencyOnBuildArtifacts();
      const upload = createDebugIdUploadFunction({ sentryBuildPluginManager });

      initialOptions.metafile = true;
      onEnd(async result => {
        // The metafile lists outputs relative to `absWorkingDir`, not to the process.
        const outputDir = initialOptions.absWorkingDir ?? process.cwd();
        const buildArtifacts = result.metafile
          ? Object.keys(result.metafile.outputs).map(output => path.resolve(outputDir, output))
          : [];
        const { sourceMaps } = sentryBuildPluginManager;
        const allMaps = buildArtifacts.filter(artifact => artifact.endsWith('.map'));

        try {
          await sentryBuildPluginManager.createRelease();

          const deleteWithoutUpload = sourceMapDecision.deleteAfterUpload && !sourceMaps.uploadPossible;
          if (stampEmittedFiles) {
            if (initialOptions.write === false) {
              logger.debug('Build output is not written to disk. Skipping debug ID injection into build artifacts.');
            } else {
              // esbuild has no hook to modify outputs before they are written, so the emitted
              // artifacts get stamped on disk.
              await Promise.all(
                buildArtifacts
                  .filter(isJsFile)
                  .map(bundle => addDebugIdToEmittedArtifacts(bundle, logger, options.sourcemaps?.resolveSourceMap)),
              );
            }
          } else if (uploadEnabled) {
            // The upload globs the paths, and glob reads backslashes as escapes.
            // When no upload can run, this logs why.
            const { uploaded, uploadedSourceMapPaths } = await upload(
              buildArtifacts.map(artifact => artifact.split(path.sep).join('/')),
            );

            // esbuild writes before `onEnd` runs, so the maps are deleted from disk
            // afterwards instead of being dropped from the output like in other bundlers.
            // A map the plugin turned on never stays in the output. A map the user
            // enabled is only deleted once it was uploaded, unless `sourcemaps.delete`
            // asks for it, which does not depend on the upload.
            if (sourceMapDecision.deleteAfterUpload && !deleteWithoutUpload) {
              const mapsToDelete = sourceMapDecision.removeAllSourceMaps ? allMaps : uploadedSourceMapPaths;

              if (uploaded || options.sourcemaps?.delete === true) {
                await sourceMaps.deleteFromOutput(mapsToDelete);
              } else if (mapsToDelete.length > 0) {
                logger.error('The source maps were not uploaded, so they stay in the build output.');
              }
            }
          }

          if (deleteWithoutUpload) {
            const bundleOf = (map: string): string => map.slice(0, -'.map'.length);
            const isUploaded = (map: string): boolean =>
              isJsFile(bundleOf(map)) && sourceMaps.shouldUpload(bundleOf(map));
            await sourceMaps.deleteFromOutput(
              sourceMapDecision.removeAllSourceMaps ? allMaps : allMaps.filter(isUploaded),
            );
          }
        } catch (error) {
          // esbuild already wrote the maps, and `sourcemaps.delete: true` also
          // applies when the release or upload step fails.
          if (options.sourcemaps?.delete === true && sourceMapDecision.deleteAfterUpload) {
            await sourceMaps.deleteFromOutput(allMaps);
          }
          throw error;
        } finally {
          freeGlobalDependencyOnBuildArtifacts();
          await sentryBuildPluginManager.deleteArtifacts();
        }
      });
    },
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default sentryEsbuildPlugin;
export type { Options as SentryEsbuildPluginOptions } from '../core';
