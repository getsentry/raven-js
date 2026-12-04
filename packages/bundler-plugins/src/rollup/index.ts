/* oxlint-disable max-lines */
import type { ChunkGraphNode, InternalOptions, Options, SentryBuildPluginManager } from '../core';
import {
  createSentryBuildPluginManager,
  generateReleaseInjectorCode,
  generateModuleMetadataInjectorCode,
  isJsFile,
  isInitialChunk,
  SERVER_MODULES_PLACEHOLDER,
  shouldSkipCodeInjection,
  getDebugIdSnippet,
  createDebugIdUploadFunction,
  globFiles,
  createComponentNameAnnotateHooks,
  getServerModulesReplacement,
  replaceInCode,
  CodeInjection,
  getCodeInjectionPosition,
  getSourceMapFeatures,
} from '../core';
import type { ComponentAnnotationTransformMeta } from '../core/component-annotation-oxc';
import { createCallSiteRewriter, type PluginContextLike, type TransformMeta } from '../rewriter';
import type { SourceMap } from 'magic-string';
import MagicString from 'magic-string';
import * as path from 'node:path';
import { createRequire } from 'node:module';
import { finalizeRolldownDebugIds, getDebugIdForChunk, hasExistingDebugID } from './debug-id-injection';
import { createFlagReplacement } from './flag-replacement';
import { stampDebugIds, type OutputBundle } from './debug-id-stamping';
import { createSourceMapHandling, type OutputDestinationOptions } from './source-map-handling';
import { createViteSourceMapHooks, type ViteResolvedConfig } from '../vite/source-map-hooks';
import {
  createViteReleaseHtmlInjection,
  type BuildInputOptions,
  type ViteHookContext,
} from '../vite/release-html-injection';

// The subset of Rollup's `TransformResult` that this plugin's `transform`
// hook actually returns. Defined locally instead of imported from `rollup`
// because `rollup` is an optional dependency.
type TransformResult = { code: string; map?: SourceMap | string | { mappings: string } | null } | null | undefined;

type ViteModule = {
  parseAstAsync?: (code: string, options: { lang: 'jsx' | 'tsx' }) => Promise<unknown>;
};

type ViteParseAstAsync = NonNullable<ViteModule['parseAstAsync']>;

let viteParseAstAsyncPromise: Promise<ViteParseAstAsync | null> | undefined;

// Rolldown sets `meta.rolldownVersion` on the plugin context.
type PluginContext = ViteHookContext & { meta?: { rolldownVersion?: string } };

const JS_MODULE_ID_FILTER = /\.[cm]?[jt]sx?(?:[?#].*)?$/;
const JSX_MODULE_ID_FILTER = /\.[jt]sx(?:[?#].*)?$/;

function getRollupMajorVersion(): string | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - Rollup already transpiles this for us
    const req = createRequire(import.meta.url);
    const rollup = req('rollup') as { VERSION?: string };
    return rollup.VERSION?.split('.')[0];
  } catch {
    // do nothing, we'll just not report a version
  }

  return undefined;
}

function getViteParseAstAsync(): Promise<ViteParseAstAsync | null> {
  if (!viteParseAstAsyncPromise) {
    viteParseAstAsyncPromise = Promise.resolve()
      .then(async () => {
        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore - Vite is an optional runtime peer for this package
        const viteModule = createRequire(import.meta.url)('vite') as ViteModule;

        if (typeof viteModule.parseAstAsync !== 'function') {
          return null;
        }

        try {
          await viteModule.parseAstAsync('const x = <div />;', { lang: 'tsx' });
        } catch {
          return null;
        }

        return viteModule.parseAstAsync;
      })
      .catch(() => null);
  }

  return viteParseAstAsyncPromise;
}

// Plain Rollup builds get no module versions unless the user opts in, see `injectModuleVersions`.
function mayInjectModuleVersions(injectModuleVersions: boolean | undefined, buildTool: 'rollup' | 'vite'): boolean {
  return injectModuleVersions === true || (buildTool === 'vite' && injectModuleVersions !== false);
}

/**
 * @ignore - internal plugin factory shared by the Rollup and Vite plugins.
 *
 * `main` carries injection, release creation and the upload. `transform` changes modules, and is
 * only there when an option needs it. `post` runs last in `generateBundle`,
 * copies chunks and their source maps into the upload staging folder and drops the map assets
 * from the bundle, so the bundler never writes them.
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function _createRollupPluginInternals(
  userOptions: InternalOptions = {},
  buildTool: 'rollup' | 'vite',
  buildToolMajorVersion?: string,
) {
  const sentryBuildPluginManager = createSentryBuildPluginManager(userOptions, {
    loggerPrefix: userOptions._metaOptions?.loggerPrefixOverride ?? `[sentry-${buildTool}-plugin]`,
    buildTool,
    buildToolMajorVersion: buildToolMajorVersion || getRollupMajorVersion(),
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
      main: {
        name: 'sentry-noop-plugin',
      },
      transform: undefined,
      post: undefined,
    };
  }

  if (process.cwd().match(/\\node_modules\\|\/node_modules\//)) {
    logger.warn('Running Sentry plugin from within a `node_modules` folder. Some features may not work.');
  }

  const freeGlobalDependencyOnBuildArtifacts = createDependencyOnBuildArtifacts();
  const upload = createDebugIdUploadFunction({ sentryBuildPluginManager });
  const { injectDebugIds, upload: uploadEnabled, stampEmittedFiles } = getSourceMapFeatures(options);
  const sourceMapHandling = createSourceMapHandling(sentryBuildPluginManager);
  const releaseInjectionCode = new CodeInjection();
  const chunkInjectionCode = new CodeInjection();

  if (!options.release.inject) {
    logger.debug('Release injection disabled via `release.inject` option. Will not inject release.');
  } else if (!options.release.name) {
    logger.debug(
      'No release name provided. Will not inject release. Please set the `release.name` option to identify your release.',
    );
  } else {
    releaseInjectionCode.append(
      generateReleaseInjectorCode({
        release: options.release.name,
        injectBuildInformation: options._experiments.injectBuildInformation || false,
      }),
    );
  }

  if (Object.keys(bundleMetadata).length > 0) {
    chunkInjectionCode.append(generateModuleMetadataInjectorCode(bundleMetadata));
  }

  const releaseHtmlInjection =
    options.release.inject === 'html' && buildTool === 'vite' && !releaseInjectionCode.isEmpty()
      ? createViteReleaseHtmlInjection(releaseInjectionCode, logger)
      : undefined;

  if (options.release.inject === 'html' && buildTool === 'rollup') {
    logger.warn(
      "`release.inject: 'html'` is not supported by the Rollup plugin, because Rollup does not emit HTML. Injecting the release into the startup chunks instead.",
    );
  }

  const transformAnnotations = options.reactComponentAnnotation?.enabled
    ? createComponentNameAnnotateHooks(
        options.reactComponentAnnotation?.ignoredComponents || [],
        !!options.reactComponentAnnotation?._experimentalInjectIntoHtml,
        {
          // Vite 8 already loads an oxc-based parser, so reuse it.
          getParseAstAsync: buildTool === 'vite' && buildToolMajorVersion === '8' ? getViteParseAstAsync : undefined,
          logger,
        },
      )
    : undefined;

  const flagReplacement = createFlagReplacement(buildTool, replacementValues);
  const rewriter =
    flagReplacement.rules.length > 0 ? createCallSiteRewriter(flagReplacement.rules, { logger }) : undefined;

  function buildStart(this: ViteHookContext | undefined, inputOptions?: BuildInputOptions): void {
    releaseHtmlInjection?.buildStart(this, inputOptions);

    void sentryBuildPluginManager.telemetry.emitBundlerPluginExecutionSignal().catch(() => {
      // Telemetry failures are acceptable
    });
  }

  async function transform(
    this: PluginContextLike | undefined,
    code: string,
    id: string,
    meta?: ComponentAnnotationTransformMeta & TransformMeta,
  ): Promise<TransformResult> {
    // Component annotations are only in user code and boolean flag replacements are
    // only in Sentry code. If we successfully add annotations, we can return early.
    if (transformAnnotations) {
      const result = await transformAnnotations.transform(code, id, meta);
      if (result) {
        return result;
      }
    }

    return rewriter?.transform(code, id, this ?? undefined, meta) ?? null;
  }

  function renderChunk(
    this: PluginContext | undefined,
    code: string,
    chunk: { fileName: string; facadeModuleId?: string | null; isEntry?: boolean },
    _?: unknown,
    meta?: { magicString?: MagicString; chunks?: Record<string, ChunkGraphNode> },
  ): {
    code: string;
    map?: SourceMap;
  } | null {
    if (!isJsFile(chunk.fileName)) {
      return null; // returning null means not modifying the chunk at all
    }

    // Skip empty chunks and HTML facade chunks (Vite MPA)
    if (shouldSkipCodeInjection(code, chunk.facadeModuleId)) {
      return null;
    }

    const injectCode = new CodeInjection();

    if (!releaseHtmlInjection?.inHtml(this) && isInitialChunk(chunk, meta?.chunks)) {
      injectCode.append(releaseInjectionCode);
    }

    injectCode.append(chunkInjectionCode);

    if (injectDebugIds && !hasExistingDebugID(code)) {
      const debugId = getDebugIdForChunk(code, !!this?.meta?.rolldownVersion);
      injectCode.append(getDebugIdSnippet(debugId));
    }

    if (injectCode.isEmpty()) {
      return null;
    }

    const ms = meta?.magicString || new MagicString(code, { filename: chunk.fileName });
    const injectionPosition = getCodeInjectionPosition(code);
    const codeToInject = injectionPosition === code.length ? `\n${injectCode.code()}` : injectCode.code();
    ms.appendLeft(injectionPosition, codeToInject);

    // Rolldown can pass a native MagicString instance in meta.magicString
    // https://rolldown.rs/in-depth/native-magic-string#usage-examples
    if (ms?.constructor?.name === 'BindingMagicString') {
      // Rolldown docs say to return the magic string instance directly in this case
      return { code: ms as unknown as string };
    }

    return {
      code: ms.toString(),
      map: ms.generateMap({ file: chunk.fileName, hires: 'boundary' }),
    };
  }

  /**
   * Resolves Rolldown's placeholder debug IDs, then stamps debug IDs into the emitted chunks and
   * source maps.
   *
   * Without an upload the emitted artifacts get stamped here. Not in `renderChunk`: minifiers running
   * after it would strip the comment. Rollup computes `[hash]` file names before this hook, so only
   * plugins that hash the final assets afterwards (e.g. subresource integrity) see the stamped content.
   */
  function generateBundle(this: PluginContext | undefined, _outputOptions: unknown, bundle: OutputBundle): void {
    if (this?.meta?.rolldownVersion) {
      finalizeRolldownDebugIds(bundle);
    }

    if (!stampEmittedFiles) {
      return;
    }

    stampDebugIds(bundle, true);
  }

  async function writeBundle(outputOptions: OutputDestinationOptions, bundle: OutputBundle | undefined): Promise<void> {
    const staging = await sourceMapHandling.takeStaging(outputOptions, bundle);
    let stagingHandedOver = false;

    try {
      await sentryBuildPluginManager.createRelease();

      if (uploadEnabled) {
        let buildArtifacts: string[];
        if (outputOptions.dir) {
          const outputDir = outputOptions.dir;
          const JS_AND_MAP_PATTERNS = [
            '/**/*.js',
            '/**/*.mjs',
            '/**/*.cjs',
            '/**/*.js.map',
            '/**/*.mjs.map',
            '/**/*.cjs.map',
          ].map(q => `${q}?(\\?*)?(#*)`); // We want to allow query and hash strings at the end of files
          buildArtifacts = await globFiles(JS_AND_MAP_PATTERNS, { root: outputDir });
        } else if (outputOptions.file) {
          buildArtifacts = [outputOptions.file];
        } else {
          buildArtifacts = Object.keys(bundle ?? {}).map(asset => path.join(path.resolve(), asset));
        }
        stagingHandedOver = true;
        await upload(buildArtifacts, { staging });
      } else {
        stagingHandedOver = true;
        await staging?.discard();
      }
    } catch (e) {
      if (!stagingHandedOver) {
        await staging?.keep('The source map upload did not run.');
      }
      throw e;
    } finally {
      freeGlobalDependencyOnBuildArtifacts();
      await sentryBuildPluginManager.deleteArtifacts();
    }
  }

  const name = `sentry-${buildTool}-plugin`;
  const transformPlugin =
    transformAnnotations || rewriter
      ? {
          name: `sentry-${buildTool}-transform`,
          transform: buildTool === 'vite' ? { filter: { id: JSX_MODULE_ID_FILTER }, handler: transform } : transform,
        }
      : undefined;

  // Vite warns about `rollupOptions.output.sourcemap`, so the Vite plugin
  // decides in a `config` hook instead.
  const viteSourceMapHooks =
    buildTool === 'vite' ? createViteSourceMapHooks(sentryBuildPluginManager, sourceMapHandling) : undefined;

  const main = {
    name,
    buildStart,
    ...flagReplacement.hooks,
    ...(viteSourceMapHooks
      ? { configResolved: viteSourceMapHooks.configResolved, outputOptions: viteSourceMapHooks.outputOptions }
      : { outputOptions: sourceMapHandling.outputOptions }),
    ...(releaseHtmlInjection ? { transformIndexHtml: releaseHtmlInjection.transformIndexHtml } : {}),
    renderChunk,
    generateBundle: { order: 'pre' as const, handler: generateBundle },
    writeBundle,
  };

  const post = {
    name: buildTool === 'vite' ? 'sentry-vite-upload-staging' : 'sentry-rollup-upload-staging',
    // On the post plugin, so framework plugins that set `build.sourcemap`
    // themselves run first and the decision sees the merged setting.
    ...(viteSourceMapHooks ? { config: viteSourceMapHooks.config } : {}),
    generateBundle: {
      order: 'post' as const,
      async handler(outputOptions: OutputDestinationOptions, bundle: OutputBundle, isWrite?: boolean): Promise<void> {
        if (buildTool === 'vite' && stampEmittedFiles) {
          // Vite's module preload rewrite in `generateBundle` regenerates the source map of every
          // chunk with a dynamic import, which drops the debug ID the main plugin stamped in its
          // `pre` hook. Restore it without touching the chunk code, so file hashes stay valid.
          stampDebugIds(bundle, false);
        }

        await sourceMapHandling.stageSourceMaps(outputOptions, bundle, isWrite);
      },
    },
  };

  const moduleVersions = mayInjectModuleVersions(options.injectModuleVersions, buildTool)
    ? createModuleVersionsPlugin(sentryBuildPluginManager, buildTool, options.injectModuleVersions === true)
    : undefined;

  return { main, transform: transformPlugin, post, moduleVersions };
}

/**
 * Replaces the module versions placeholder in its own plugin, so builds that cannot contain it register no
 * `transform` hook, and the hook filter keeps every other module from reaching the handler.
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function createModuleVersionsPlugin(
  sentryBuildPluginManager: SentryBuildPluginManager,
  buildTool: 'rollup' | 'vite',
  forced: boolean,
) {
  let root: string | undefined;
  // Vite before 6 has no environments and runs an SSR build with its own config.
  let viteSsrBuild = false;

  return {
    name: `sentry-${buildTool}-module-versions`,
    ...(buildTool === 'vite'
      ? {
          configResolved(config: ViteResolvedConfig): void {
            root = config.root;
            viteSsrBuild = !!config.build.ssr;
          },
          ...(forced ? {} : { applyToEnvironment: isServerEnvironment }),
        }
      : {}),
    transform: {
      filter: { id: JS_MODULE_ID_FILTER, code: SERVER_MODULES_PLACEHOLDER },
      handler(this: ViteHookContext | undefined, code: string): TransformResult {
        // Rollup before 4.38 and Vite before 6.3 ignore the filter.
        if (!code.includes(SERVER_MODULES_PLACEHOLDER)) {
          return null;
        }

        const environment = this?.environment;
        const serverModules = sentryBuildPluginManager.getModuleVersions({
          root,
          isServerBuild: environment ? isServerEnvironment(environment) : viteSsrBuild,
        });
        return serverModules ? replaceInCode(code, getServerModulesReplacement(serverModules)) : null;
      },
    },
  };
}

type ViteEnvironment = NonNullable<ViteHookContext['environment']>;

function isServerEnvironment(environment: ViteEnvironment): boolean {
  return environment.config?.consumer === 'server';
}

/**
 * @ignore - this is the internal plugin factory function only used for the Vite plugin!
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function _rollupPluginInternal(
  userOptions: Options = {},
  buildTool: 'rollup' | 'vite',
  buildToolMajorVersion?: string,
) {
  return _createRollupPluginInternals(userOptions, buildTool, buildToolMajorVersion).main;
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type, @typescript-eslint/no-explicit-any
export function sentryRollupPlugin(userOptions: Options = {}): any {
  const { main, transform, post, moduleVersions } = _createRollupPluginInternals(userOptions, 'rollup');
  // We return an array here so we don't break backwards compatibility with what
  // unplugin used to return
  return [main, transform, moduleVersions, post].filter(plugin => plugin !== undefined);
}

export type { Options as SentryRollupPluginOptions } from '../core';
