// Orchestrion code-transform loader + webpack plugin. The loader is exposed
// separately because Turbopack can only take webpack loaders (via `turbopack.rules`), not plugins.

import { SDK_VERSION } from '@sentry/core';
import type { Compiler } from 'webpack';
import type { InstrumentationConfig } from '../apmTypes';

import { instrumentedModuleNames, SENTRY_INSTRUMENTATIONS } from '../config';
import codeTransformerWebpack from '@apm-js-collab/code-transformer-bundler-plugins/webpack';
import type { PluginOptions } from './options';
import { getOrchestrionLoaderPath, resolveOrchestrionRuntimeRequest, SNIPPET_IMPORT_SPECIFIER } from './resolve';

import { serializeInstrumentations as serializeInstrumentationsImpl } from '@apm-js-collab/code-transformer-bundler-plugins/core';
import type { AnyInstrumentationConfig, SerializableInstrumentationConfig } from '../apmTypes';
import { externalEntryMatchesModule, externalizedModulesWarning, orchestrionTransformOptions, ORCHESTRION_BUNDLER_MARKER_BANNER } from './options';

// Explicitly annotated with the vendored types so the emitted declaration doesn't reference
// `@apm-js-collab/code-transformer-bundler-plugins` — a bundled devDependency consumers don't have.
// Upstream also allows a function in `transform`. The vendored configs only allow a string there,
// and the serializer copies `transform` unchanged, so its output only contains strings too.
export const serializeInstrumentations = serializeInstrumentationsImpl as (
  configs: AnyInstrumentationConfig[],
) => SerializableInstrumentationConfig[];
export type { SerializableInstrumentationConfig } from '../apmTypes';

export { getOrchestrionLoaderPath, resolveOrchestrionRuntimeRequest };

/** The central instrumentation config, to pass as the loader's `instrumentations` option. */
export function getSentryInstrumentations(): InstrumentationConfig[] {
  return SENTRY_INSTRUMENTATIONS;
}

// Handles the declarative `externals` shapes (string, RegExp, object, arrays
// thereof). Function externals (e.g. webpack-node-externals) are skipped: they
// may resolve asynchronously, so they can't be probed reliably here.
function externalizedWebpackModules(externals: unknown, moduleNames: string[]): string[] {
  const entries = Array.isArray(externals) ? externals : [externals];
  return moduleNames.filter(name =>
    entries.some(entry => {
      if (typeof entry === 'string') {
        return externalEntryMatchesModule(entry, name);
      }
      if (entry instanceof RegExp) {
        return entry.test(name);
      }
      if (entry && typeof entry === 'object') {
        return name in entry;
      }
      return false;
    }),
  );
}

// The injected module-injected snippet imports `@sentry/server-utils` from
// INSIDE transformed `node_modules` files. Under isolated installs (pnpm) that
// bare specifier doesn't resolve from an instrumented package's location, so map
// it — exact-match only (the `$` suffix / `onlyModule`) — to this package's own
// resolution, in whichever alias form the config already uses. Exact-match keeps
// it from swallowing its own subpaths (e.g. `/orchestrion/vite`), which resolve
// on their own. A user's own alias for the specifier is left untouched, and
// externals still win — webpack consults `externals` before resolving — so
// setups that externalize the runtime (e.g. Next.js) are unaffected.
function addOrchestrionResolveAlias(compiler: Compiler): void {
  const resolved = resolveOrchestrionRuntimeRequest(SNIPPET_IMPORT_SPECIFIER);
  if (!resolved) {
    return;
  }

  const resolveOptions = (compiler.options.resolve ??= {});
  const alias = resolveOptions.alias;
  if (Array.isArray(alias)) {
    if (!alias.some(entry => entry.name === SNIPPET_IMPORT_SPECIFIER)) {
      alias.push({ name: SNIPPET_IMPORT_SPECIFIER, alias: resolved, onlyModule: true });
    }
    return;
  }

  const aliasMap = (resolveOptions.alias = alias ?? {});
  if (!(`${SNIPPET_IMPORT_SPECIFIER}$` in aliasMap) && !(SNIPPET_IMPORT_SPECIFIER in aliasMap)) {
    aliasMap[`${SNIPPET_IMPORT_SPECIFIER}$`] = resolved;
  }
}

/**
 * The code-transform webpack plugin, pre-fed the instrumentation config.
 *
 * Instrumented packages marked as `externals` never pass through the code
 * transform, so a compilation warning is emitted for them.
 */
export function sentryOrchestrionWebpackPlugin(options: PluginOptions = {}): { apply(compiler: Compiler): void } {
  if (options.buildTimeInstrumentation === false) {
    // Inert plugin — no code transform, so no instrumentation lands in the bundle.
    return { apply: () => undefined };
  }

  const plugin = codeTransformerWebpack({
    ...orchestrionTransformOptions(options, { injectDiagnostics: false }),
    // The upstream plugin's own loader path points next to its bundled code, at
    // a file rollup never emitted; use our bundled loader entrypoint instead
    // (which also bakes in the module-injected transform for Turbopack).
    loaderPath: getOrchestrionLoaderPath(),
    // The loader ident hashes the instrumentations and each custom transform's
    // source text, but not data a transform reads without naming it — our
    // subscriber-definitions table. Key persistent caches on the SDK version so
    // a release changing that table busts them.
    cacheVersion: SDK_VERSION,
  });
  const moduleNames = instrumentedModuleNames(options.instrumentations);
  // The upstream plugin is a class instance, so `apply` is overridden in place
  // rather than spread into a new object (which would lose prototype methods).
  const apply = plugin.apply.bind(plugin);
  plugin.apply = (compiler: Compiler): void => {
    const externalizedModules = externalizedWebpackModules(compiler.options.externals, moduleNames);
    if (externalizedModules.length > 0) {
      compiler.hooks.thisCompilation.tap('SentryOrchestrionExternalsCheck', compilation => {
        compilation.warnings.push(new compiler.webpack.WebpackError(externalizedModulesWarning(externalizedModules)));
      });
    }
    // Prepend the orchestrion banner at PROCESS_ASSETS_STAGE_ADDITIONS (before
    // SourceMapDevToolPlugin runs at PROCESS_ASSETS_STAGE_DEV_TOOLING) so
    // webpack shifts source map mappings to account for the banner.
    const ConcatSource = compiler.webpack?.sources?.ConcatSource;
    const additionsStage = compiler.webpack?.Compilation?.PROCESS_ASSETS_STAGE_ADDITIONS;
    if (ConcatSource && additionsStage !== undefined) {
      compiler.hooks.thisCompilation.tap('SentryOrchestrionBanner', compilation => {
        compilation.hooks.processAssets.tap(
          {
            name: 'SentryOrchestrionBanner',
            stage: additionsStage,
          },
          () => {
            for (const entrypoint of compilation.entrypoints.values()) {
              const chunk = entrypoint.getEntrypointChunk?.();
              for (const assetName of chunk?.files ?? []) {
                if (!/\.(js|ts|jsx|tsx|mjs|cjs)(\?[^?]*)?(#[^#]*)?$/.test(assetName)) {
                  continue;
                }
                compilation.updateAsset(
                  assetName,
                  source => new ConcatSource(ORCHESTRION_BUNDLER_MARKER_BANNER, source),
                );
              }
            }
          },
        );
      });
    }
    addOrchestrionResolveAlias(compiler);
    apply(compiler);
  };
  return plugin;
}
