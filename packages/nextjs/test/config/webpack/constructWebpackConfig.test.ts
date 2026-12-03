// mock helper functions not tested directly in this file
import '../mocks';
import * as coreServer from '@sentry/core/server';
import * as fs from 'fs';
import type * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as getBuildPluginOptionsModule from '../../../src/config/getBuildPluginOptions';
import { getDeleteSourceMapsOption } from '../../../src/config/sourceMapOptions';
import type { SentryBuildOptions } from '../../../src/config/types';
import * as util from '../../../src/config/util';
import {
  CLIENT_SDK_CONFIG_FILE,
  clientBuildContext,
  clientWebpackConfig,
  edgeBuildContext,
  exportedNextConfig,
  serverBuildContext,
  serverWebpackConfig,
  userNextConfig,
} from '../fixtures';
import { materializeFinalNextConfig, materializeFinalWebpackConfig } from '../testUtils';

const realFs = await vi.importActual<typeof fs>('fs');
const realOs = await vi.importActual<typeof os>('os');

// Only the plugin factory is stubbed — `resolveOrchestrionRuntimeRequest` must stay real because
// the externals handler under test uses it.
vi.mock('@sentry/server-utils/orchestrion/webpack', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sentryOrchestrionWebpackPlugin: () => ({ _name: 'sentry-orchestrion-webpack-plugin' }),
}));

beforeEach(() => {
  vi.stubEnv('SENTRY_AUTH_TOKEN', 'token');
  vi.stubEnv('SENTRY_ORG', 'org');
  vi.stubEnv('SENTRY_PROJECT', 'project');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('constructWebpackConfigFunction()', () => {
  it('includes expected properties', async () => {
    vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
      sentryWebpackPlugin: () => ({
        _name: 'sentry-webpack-plugin',
      }),
    }));

    const finalWebpackConfig = await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: serverWebpackConfig,
      incomingWebpackBuildContext: serverBuildContext,
    });

    expect(finalWebpackConfig).toEqual(
      expect.objectContaining({
        devtool: 'source-map',
        entry: expect.any(Object), // `entry` is tested specifically elsewhere
        plugins: expect.arrayContaining([expect.objectContaining({ _name: 'sentry-webpack-plugin' })]),
      }),
    );
  });

  it('preserves existing devtool setting', async () => {
    const customDevtool = 'eval-source-map';
    const finalWebpackConfig = await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: {
        ...serverWebpackConfig,
        devtool: customDevtool,
      },
      incomingWebpackBuildContext: serverBuildContext,
      sentryBuildTimeOptions: {},
    });

    expect(finalWebpackConfig.devtool).toEqual(customDevtool);
  });

  it('turns source map deletion on for client builds when not explicitly set', async () => {
    const getBuildPluginOptionsSpy = vi.spyOn(getBuildPluginOptionsModule, 'getBuildPluginOptions');
    vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
      sentryWebpackPlugin: () => ({
        _name: 'sentry-webpack-plugin',
      }),
    }));
    const sentryBuildTimeOptions: SentryBuildOptions = { sourcemaps: {} };

    await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: clientWebpackConfig,
      incomingWebpackBuildContext: clientBuildContext,
      sentryBuildTimeOptions,
    });

    expect(getBuildPluginOptionsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sentryBuildOptions: sentryBuildTimeOptions,
        buildTool: 'webpack-client',
        distDirAbsPath: expect.any(String),
        releaseName: undefined,
      }),
    );
    expect(sentryBuildTimeOptions.sourcemaps).toEqual({});
    expect(getDeleteSourceMapsOption(sentryBuildTimeOptions)).toBe(true);

    getBuildPluginOptionsSpy.mockRestore();
  });

  // Each row: the client `devtool` that Next.js hands over (`source-map` with
  // `productionBrowserSourceMaps`), the user's `sourcemaps` options, and
  // whether the plugin removes every client map.
  it.each([
    ['the SDK turns the maps on', undefined, {}, true],
    ['`productionBrowserSourceMaps` is set', 'source-map', {}, true],
    ['the user set `deleteSourcemapsAfterUpload: false`', 'source-map', { deleteSourcemapsAfterUpload: false }, false],
    ['the user set `filesToDeleteAfterUpload`', undefined, { filesToDeleteAfterUpload: ['custom/**/*.map'] }, false],
    ['`disable` is true', 'source-map', { disable: true }, false],
    ['`disable` is "disable-upload"', 'source-map', { disable: 'disable-upload' }, false],
    [
      '`disable` is true and the user deletes',
      'source-map',
      { disable: true, deleteSourcemapsAfterUpload: true },
      true,
    ],
    [
      '`disable` is "disable-upload" and the user deletes',
      'source-map',
      { disable: 'disable-upload', deleteSourcemapsAfterUpload: true },
      true,
    ],
  ] as const)('client source map deletion when %s', async (_, devtool, sourcemaps, deletesAll) => {
    const sentryWebpackPlugin = vi.fn(() => ({ _name: 'sentry-webpack-plugin' }));
    vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({ sentryWebpackPlugin }));

    await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: { ...clientWebpackConfig, devtool },
      incomingWebpackBuildContext: clientBuildContext,
      sentryBuildTimeOptions: { sourcemaps: { ...sourcemaps } },
    });

    expect(sentryWebpackPlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcemaps: expect.objectContaining({ sdkDeleteSourceMaps: deletesAll }),
      }),
    );
  });

  // Each row: the client `devtool` that Next.js hands over, the user's `sourcemaps` options, the
  // `devtool` of the final config, and whether the plugin removes every client map.
  it.each([
    [undefined, { upload: false }, undefined, false],
    [undefined, { injectDebugIds: false }, undefined, false],
    [undefined, { upload: false, delete: false }, 'hidden-source-map', false],
    ['source-map', { upload: false, delete: true }, 'source-map', true],
    [undefined, { delete: false }, 'hidden-source-map', false],
    ['source-map', { delete: true }, 'source-map', true],
    ['source-map', { delete: false, deleteSourcemapsAfterUpload: true }, 'source-map', false],
    [undefined, { delete: true, filesToDeleteAfterUpload: ['custom/**/*.map'] }, 'hidden-source-map', true],
  ] as const)(
    'with the client devtool %s and `sourcemaps: %j` it sets devtool %s',
    async (devtool, sourcemaps, expectedDevtool, deletesAll) => {
      const sentryWebpackPlugin = vi.fn(() => ({ _name: 'sentry-webpack-plugin' }));
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({ sentryWebpackPlugin }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: { ...clientWebpackConfig, devtool },
        incomingWebpackBuildContext: clientBuildContext,
        sentryBuildTimeOptions: { sourcemaps: { ...sourcemaps } },
      });

      expect(finalWebpackConfig.devtool).toBe(expectedDevtool);
      expect(sentryWebpackPlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          sourcemaps: expect.objectContaining({
            sdkDeleteSourceMaps: deletesAll,
            upload: 'upload' in sourcemaps ? sourcemaps.upload : undefined,
            injectDebugIds: 'injectDebugIds' in sourcemaps ? sourcemaps.injectDebugIds : undefined,
          }),
        }),
      );
      // The plugin would also remove the server source maps.
      expect(sentryWebpackPlugin).not.toHaveBeenCalledWith(
        expect.objectContaining({ sourcemaps: expect.objectContaining({ delete: expect.anything() }) }),
      );
    },
  );

  it('does not auto-enable source map generation when `disable` is "disable-upload"', () => {
    const finalNextConfig = materializeFinalNextConfig(
      {
        ...exportedNextConfig,
        webpack: () => ({ ...clientWebpackConfig }) as any,
      },
      undefined,
      {
        sourcemaps: {
          disable: 'disable-upload',
        },
      },
    );

    const finalWebpackConfig = finalNextConfig.webpack?.(clientWebpackConfig, clientBuildContext);

    // The SDK must not generate source maps it will neither upload nor delete - they would be served
    // publicly from `.next/static`. Generating them is the user's call via `devtool`.
    expect(finalWebpackConfig?.devtool).toBeUndefined();
  });

  // With `useRunAfterProductionCompileHook`, the webpack plugins leave the upload and the deletion to
  // the hook. Each row: why the hook is or is not set up, the Next.js config, the Next.js version,
  // the user's `sourcemaps` options, and the client `devtool` of the final config.
  it.each([
    ['the hook is set up', {}, '15.4.1', undefined, 'hidden-source-map'],
    ['the Next.js version does not support the hook', {}, '15.3.0', undefined, undefined],
    [
      '`compiler.runAfterProductionCompile` is not a function',
      { compiler: { runAfterProductionCompile: 'not a function' } },
      '15.4.1',
      undefined,
      undefined,
    ],
    ['the hook is not set up and `delete` is `false`', {}, '15.3.0', { delete: false }, 'hidden-source-map'],
  ] as const)(
    'sets the expected client devtool with `useRunAfterProductionCompileHook` when %s',
    (_, nextConfig, nextJsVersion, sourcemaps, expectedDevtool) => {
      const getNextjsVersionSpy = vi.spyOn(util, 'getNextjsVersion').mockReturnValue(nextJsVersion);
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const sentryOptions: SentryBuildOptions = { useRunAfterProductionCompileHook: true, sourcemaps };

      const finalNextConfig = materializeFinalNextConfig(
        {
          ...exportedNextConfig,
          ...nextConfig,
          webpack: () => ({ ...clientWebpackConfig }) as any,
        } as typeof exportedNextConfig,
        undefined,
        sentryOptions,
      );

      const finalWebpackConfig = finalNextConfig.webpack?.(clientWebpackConfig, clientBuildContext);

      // Without the hook, no step uploads or deletes the source maps. They would be served publicly
      // from `.next/static`.
      expect(finalWebpackConfig?.devtool).toBe(expectedDevtool);

      getNextjsVersionSpy.mockRestore();
      warnSpy.mockRestore();
    },
  );

  it('passes useRunAfterProductionCompileHook to getBuildPluginOptions when enabled', async () => {
    const getBuildPluginOptionsSpy = vi.spyOn(getBuildPluginOptionsModule, 'getBuildPluginOptions');
    vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
      sentryWebpackPlugin: () => ({
        _name: 'sentry-webpack-plugin',
      }),
    }));

    await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: serverWebpackConfig,
      incomingWebpackBuildContext: serverBuildContext,
      sentryBuildTimeOptions: {
        useRunAfterProductionCompileHook: true,
      },
    });

    expect(getBuildPluginOptionsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        useRunAfterProductionCompileHook: true,
      }),
    );

    getBuildPluginOptionsSpy.mockRestore();
  });

  it('passes useRunAfterProductionCompileHook to getBuildPluginOptions when disabled', async () => {
    const getBuildPluginOptionsSpy = vi.spyOn(getBuildPluginOptionsModule, 'getBuildPluginOptions');
    vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
      sentryWebpackPlugin: () => ({
        _name: 'sentry-webpack-plugin',
      }),
    }));

    await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: serverWebpackConfig,
      incomingWebpackBuildContext: serverBuildContext,
      sentryBuildTimeOptions: {
        useRunAfterProductionCompileHook: false,
      },
    });

    expect(getBuildPluginOptionsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        useRunAfterProductionCompileHook: false,
      }),
    );

    getBuildPluginOptionsSpy.mockRestore();
  });

  it('passes useRunAfterProductionCompileHook as undefined when not specified', async () => {
    const getBuildPluginOptionsSpy = vi.spyOn(getBuildPluginOptionsModule, 'getBuildPluginOptions');
    vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
      sentryWebpackPlugin: () => ({
        _name: 'sentry-webpack-plugin',
      }),
    }));

    await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: serverWebpackConfig,
      incomingWebpackBuildContext: serverBuildContext,
      sentryBuildTimeOptions: {},
    });

    expect(getBuildPluginOptionsSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        useRunAfterProductionCompileHook: undefined,
      }),
    );

    getBuildPluginOptionsSpy.mockRestore();
  });

  it('preserves unrelated webpack config options', async () => {
    const finalWebpackConfig = await materializeFinalWebpackConfig({
      exportedNextConfig,
      incomingWebpackConfig: serverWebpackConfig,
      incomingWebpackBuildContext: serverBuildContext,
    });

    // Run the user's webpack config function, so we can check the results against ours. Delete `entry` because we'll
    // test it separately, and besides, it's one that we *should* be overwriting.
    const materializedUserWebpackConfig = userNextConfig.webpack!(serverWebpackConfig, serverBuildContext);
    // @ts-expect-error `entry` may be required in real life, but we don't need it for our tests
    delete materializedUserWebpackConfig.entry;

    expect(finalWebpackConfig).toEqual(expect.objectContaining(materializedUserWebpackConfig));
  });

  it("doesn't set devtool if webpack plugin is disabled", () => {
    const finalNextConfig = materializeFinalNextConfig(
      {
        ...exportedNextConfig,
        webpack: () =>
          ({
            ...serverWebpackConfig,
            devtool: 'something-besides-source-map',
          }) as any,
      },
      undefined,
      {
        sourcemaps: {
          disable: true,
        },
      },
    );

    const finalWebpackConfig = finalNextConfig.webpack?.(serverWebpackConfig, serverBuildContext);

    expect(finalWebpackConfig?.devtool).not.toEqual('source-map');
  });

  it('uses `hidden-source-map` as `devtool` value for client-side builds', async () => {
    vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
      sentryWebpackPlugin: () => ({
        _name: 'sentry-webpack-plugin',
      }),
    }));

    const finalClientWebpackConfig = await materializeFinalWebpackConfig({
      exportedNextConfig: exportedNextConfig,
      incomingWebpackConfig: clientWebpackConfig,
      incomingWebpackBuildContext: clientBuildContext,
      sentryBuildTimeOptions: {},
    });

    const finalServerWebpackConfig = await materializeFinalWebpackConfig({
      exportedNextConfig: exportedNextConfig,
      incomingWebpackConfig: serverWebpackConfig,
      incomingWebpackBuildContext: serverBuildContext,
      sentryBuildTimeOptions: {},
    });

    expect(finalClientWebpackConfig.devtool).toEqual('hidden-source-map');
    expect(finalServerWebpackConfig.devtool).toEqual('source-map');
  });

  describe('webpack `entry` property config', () => {
    const clientConfigFilePath = `./${CLIENT_SDK_CONFIG_FILE}`;

    it('injects user config file into `_app` in server bundle and in the client bundle', async () => {
      const finalClientWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: clientWebpackConfig,
        incomingWebpackBuildContext: clientBuildContext,
      });

      expect(finalClientWebpackConfig.entry).toEqual(
        expect.objectContaining({
          'pages/_app': expect.arrayContaining([clientConfigFilePath]),
        }),
      );
    });

    it('does not inject anything into non-_app pages during client build', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: clientWebpackConfig,
        incomingWebpackBuildContext: clientBuildContext,
      });

      expect(finalWebpackConfig.entry).toEqual({
        main: './src/index.ts',
        // only _app has config file injected
        'pages/_app': ['./sentry.client.config.js', 'next-client-pages-loader?page=%2F_app'],
        'pages/_error': 'next-client-pages-loader?page=%2F_error',
        'pages/sniffTour': ['./node_modules/smellOVision/index.js', 'private-next-pages/sniffTour.js'],
        'pages/simulator/leaderboard': {
          import: ['./node_modules/dogPoints/converter.js', 'private-next-pages/simulator/leaderboard.js'],
        },
        simulatorBundle: './src/simulator/index.ts',
      });
    });
  });

  describe('treeshaking flags', () => {
    it('does not add DefinePlugin when treeshake option is not set', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {},
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin => plugin.constructor.name === 'DefinePlugin',
      ) as any;

      // Should not have a DefinePlugin for treeshaking (may have one for __SENTRY_SERVER_MODULES__)
      if (definePlugin) {
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_DEBUG__');
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_TRACING__');
        expect(definePlugin.definitions).not.toHaveProperty('__RRWEB_EXCLUDE_IFRAME__');
        expect(definePlugin.definitions).not.toHaveProperty('__RRWEB_EXCLUDE_SHADOW_DOM__');
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_EXCLUDE_REPLAY_WORKER__');
      }
    });

    it('does not add DefinePlugin when treeshake option is empty object', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {},
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin => plugin.constructor.name === 'DefinePlugin',
      ) as any;

      // Should not have treeshaking flags in DefinePlugin
      if (definePlugin) {
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_DEBUG__');
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_TRACING__');
        expect(definePlugin.definitions).not.toHaveProperty('__RRWEB_EXCLUDE_IFRAME__');
        expect(definePlugin.definitions).not.toHaveProperty('__RRWEB_EXCLUDE_SHADOW_DOM__');
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_EXCLUDE_REPLAY_WORKER__');
      }
    });

    it('adds __SENTRY_DEBUG__ flag when debugLogging is true', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              removeDebugLogging: true,
            },
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin => plugin.constructor.name === 'DefinePlugin' && plugin.definitions?.__SENTRY_DEBUG__ !== undefined,
      ) as any;

      expect(definePlugin).toBeDefined();
      expect(definePlugin.definitions.__SENTRY_DEBUG__).toBe(false);
    });

    it('adds __SENTRY_TRACING__ flag when tracing is true', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              removeTracing: true,
            },
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin => plugin.constructor.name === 'DefinePlugin' && plugin.definitions?.__SENTRY_TRACING__ !== undefined,
      ) as any;

      expect(definePlugin).toBeDefined();
      expect(definePlugin.definitions.__SENTRY_TRACING__).toBe(false);
    });

    it('adds __RRWEB_EXCLUDE_IFRAME__ flag when excludeReplayIframe is true', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              excludeReplayIframe: true,
            },
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin =>
          plugin.constructor.name === 'DefinePlugin' && plugin.definitions?.__RRWEB_EXCLUDE_IFRAME__ !== undefined,
      ) as any;

      expect(definePlugin).toBeDefined();
      expect(definePlugin.definitions.__RRWEB_EXCLUDE_IFRAME__).toBe(true);
    });

    it('adds __RRWEB_EXCLUDE_SHADOW_DOM__ flag when excludeReplayShadowDOM is true', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              excludeReplayShadowDOM: true,
            },
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin =>
          plugin.constructor.name === 'DefinePlugin' && plugin.definitions?.__RRWEB_EXCLUDE_SHADOW_DOM__ !== undefined,
      ) as any;

      expect(definePlugin).toBeDefined();
      expect(definePlugin.definitions.__RRWEB_EXCLUDE_SHADOW_DOM__).toBe(true);
    });

    it('adds __SENTRY_EXCLUDE_REPLAY_WORKER__ flag when excludeReplayCompressionWorker is true', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              excludeReplayCompressionWorker: true,
            },
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin =>
          plugin.constructor.name === 'DefinePlugin' &&
          plugin.definitions?.__SENTRY_EXCLUDE_REPLAY_WORKER__ !== undefined,
      ) as any;

      expect(definePlugin).toBeDefined();
      expect(definePlugin.definitions.__SENTRY_EXCLUDE_REPLAY_WORKER__).toBe(true);
    });

    it('adds all flags when all treeshake options are enabled', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              removeDebugLogging: true,
              removeTracing: true,
              excludeReplayIframe: true,
              excludeReplayShadowDOM: true,
              excludeReplayCompressionWorker: true,
            },
          },
        },
      });

      const definePlugins = finalWebpackConfig.plugins?.filter(
        plugin => plugin.constructor.name === 'DefinePlugin',
      ) as any[];

      // Find the plugin that has treeshaking flags (there may be another for __SENTRY_SERVER_MODULES__)
      const treeshakePlugin = definePlugins.find(
        plugin =>
          plugin.definitions.__SENTRY_DEBUG__ !== undefined ||
          plugin.definitions.__SENTRY_TRACING__ !== undefined ||
          plugin.definitions.__RRWEB_EXCLUDE_IFRAME__ !== undefined ||
          plugin.definitions.__RRWEB_EXCLUDE_SHADOW_DOM__ !== undefined ||
          plugin.definitions.__SENTRY_EXCLUDE_REPLAY_WORKER__ !== undefined,
      );

      expect(treeshakePlugin).toBeDefined();
      expect(treeshakePlugin.definitions.__SENTRY_DEBUG__).toBe(false);
      expect(treeshakePlugin.definitions.__SENTRY_TRACING__).toBe(false);
      expect(treeshakePlugin.definitions.__RRWEB_EXCLUDE_IFRAME__).toBe(true);
      expect(treeshakePlugin.definitions.__RRWEB_EXCLUDE_SHADOW_DOM__).toBe(true);
      expect(treeshakePlugin.definitions.__SENTRY_EXCLUDE_REPLAY_WORKER__).toBe(true);
    });

    it('adds flags from the top-level bundleSizeOptimizations option', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          bundleSizeOptimizations: {
            excludeDebugStatements: true,
            excludeTracing: true,
            excludeReplayIframe: true,
            excludeReplayShadowDom: true,
            excludeReplayWorker: true,
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin => plugin.constructor.name === 'DefinePlugin' && plugin.definitions?.__SENTRY_TRACING__ !== undefined,
      ) as any;

      expect(definePlugin.definitions).toEqual({
        __SENTRY_DEBUG__: false,
        __SENTRY_TRACING__: false,
        __RRWEB_EXCLUDE_IFRAME__: true,
        __RRWEB_EXCLUDE_SHADOW_DOM__: true,
        __SENTRY_EXCLUDE_REPLAY_WORKER__: true,
      });
    });

    it('does not add flags when treeshake options are false', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              removeDebugLogging: false,
              removeTracing: false,
              excludeReplayIframe: false,
              excludeReplayShadowDOM: false,
              excludeReplayCompressionWorker: false,
            },
          },
        },
      });

      const definePlugin = finalWebpackConfig.plugins?.find(
        plugin => plugin.constructor.name === 'DefinePlugin',
      ) as any;

      // Should not have treeshaking flags
      if (definePlugin) {
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_DEBUG__');
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_TRACING__');
        expect(definePlugin.definitions).not.toHaveProperty('__RRWEB_EXCLUDE_IFRAME__');
        expect(definePlugin.definitions).not.toHaveProperty('__RRWEB_EXCLUDE_SHADOW_DOM__');
        expect(definePlugin.definitions).not.toHaveProperty('__SENTRY_EXCLUDE_REPLAY_WORKER__');
      }
    });

    it('works for client builds', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: clientWebpackConfig,
        incomingWebpackBuildContext: clientBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              removeDebugLogging: true,
              removeTracing: true,
            },
          },
        },
      });

      const definePlugins = finalWebpackConfig.plugins?.filter(
        plugin => plugin.constructor.name === 'DefinePlugin',
      ) as any[];

      const treeshakePlugin = definePlugins.find(
        plugin =>
          plugin.definitions.__SENTRY_DEBUG__ !== undefined || plugin.definitions.__SENTRY_TRACING__ !== undefined,
      );

      expect(treeshakePlugin).toBeDefined();
      expect(treeshakePlugin.definitions.__SENTRY_DEBUG__).toBe(false);
      expect(treeshakePlugin.definitions.__SENTRY_TRACING__).toBe(false);
    });

    it('works for edge builds', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: edgeBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              excludeReplayIframe: true,
              excludeReplayShadowDOM: true,
            },
          },
        },
      });

      const definePlugins = finalWebpackConfig.plugins?.filter(
        plugin => plugin.constructor.name === 'DefinePlugin',
      ) as any[];

      const treeshakePlugin = definePlugins.find(
        plugin =>
          plugin.definitions.__RRWEB_EXCLUDE_IFRAME__ !== undefined ||
          plugin.definitions.__RRWEB_EXCLUDE_SHADOW_DOM__ !== undefined,
      );

      expect(treeshakePlugin).toBeDefined();
      expect(treeshakePlugin.definitions.__RRWEB_EXCLUDE_IFRAME__).toBe(true);
      expect(treeshakePlugin.definitions.__RRWEB_EXCLUDE_SHADOW_DOM__).toBe(true);
    });

    it('only adds flags for enabled options', async () => {
      vi.spyOn(coreServer, 'loadModule').mockImplementation(() => ({
        sentryWebpackPlugin: () => ({
          _name: 'sentry-webpack-plugin',
        }),
      }));

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {
          webpack: {
            treeshake: {
              removeDebugLogging: true,
              removeTracing: false, // disabled
              excludeReplayIframe: true,
              excludeReplayShadowDOM: false, // disabled
              excludeReplayCompressionWorker: true,
            },
          },
        },
      });

      const definePlugins = finalWebpackConfig.plugins?.filter(
        plugin => plugin.constructor.name === 'DefinePlugin',
      ) as any[];

      const treeshakePlugin = definePlugins.find(
        plugin =>
          plugin.definitions.__SENTRY_DEBUG__ !== undefined ||
          plugin.definitions.__RRWEB_EXCLUDE_IFRAME__ !== undefined ||
          plugin.definitions.__SENTRY_EXCLUDE_REPLAY_WORKER__ !== undefined,
      );

      expect(treeshakePlugin).toBeDefined();
      // Should have enabled flags
      expect(treeshakePlugin.definitions.__SENTRY_DEBUG__).toBe(false);
      expect(treeshakePlugin.definitions.__RRWEB_EXCLUDE_IFRAME__).toBe(true);
      expect(treeshakePlugin.definitions.__SENTRY_EXCLUDE_REPLAY_WORKER__).toBe(true);
      // Should not have disabled flags
      expect(treeshakePlugin.definitions).not.toHaveProperty('__SENTRY_TRACING__');
      expect(treeshakePlugin.definitions).not.toHaveProperty('__RRWEB_EXCLUDE_SHADOW_DOM__');
    });
  });

  describe('orchestrion webpack plugin', () => {
    const findOrchestrionPlugin = (config: { plugins?: unknown[] }): unknown =>
      config.plugins?.find(plugin => (plugin as { _name?: string })._name === 'sentry-orchestrion-webpack-plugin');

    it('adds the plugin to the node server build by default', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {},
      });

      expect(findOrchestrionPlugin(finalWebpackConfig)).toBeDefined();
    });

    it('does not add the plugin to the edge build', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: edgeBuildContext,
        sentryBuildTimeOptions: {},
      });

      expect(findOrchestrionPlugin(finalWebpackConfig)).toBeUndefined();
    });

    it('does not add the plugin to the client build', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: clientWebpackConfig,
        incomingWebpackBuildContext: clientBuildContext,
        sentryBuildTimeOptions: {},
      });

      expect(findOrchestrionPlugin(finalWebpackConfig)).toBeUndefined();
    });

    it('does not add the plugin when build-time instrumentation is turned off', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: { buildTimeInstrumentation: false },
      });

      expect(findOrchestrionPlugin(finalWebpackConfig)).toBeUndefined();
    });
  });

  describe('orchestrion runtime externals', () => {
    it('prepends an externals handler that forwards runtime packages through @sentry/nextjs', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: {},
      });

      const externals = finalWebpackConfig.externals as ((data: { request?: string }) => Promise<string | undefined>)[];

      expect(Array.isArray(externals)).toBe(true);
      await expect(externals[0]({ request: '@sentry/server-runtime-injection/register' })).resolves.toBe(
        'commonjs @sentry/nextjs/orchestrion-runtime/register',
      );
      await expect(externals[0]({ request: 'some-other-package' })).resolves.toBeUndefined();
    });

    it('does not touch `externals` when build-time instrumentation is turned off', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: serverBuildContext,
        sentryBuildTimeOptions: { buildTimeInstrumentation: false },
      });

      expect(finalWebpackConfig.externals).toBeUndefined();
    });

    it('does not touch `externals` on the edge build', async () => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext: edgeBuildContext,
        sentryBuildTimeOptions: {},
      });

      expect(finalWebpackConfig.externals).toBeUndefined();
    });
  });

  describe('tunnel route value injection', () => {
    let projectDir: string | undefined;
    let cwdSpy: ReturnType<typeof vi.spyOn> | undefined;

    afterEach(() => {
      vi.mocked(fs.statSync).mockReset();
      cwdSpy?.mockRestore();
      if (projectDir) {
        realFs.rmSync(projectDir, { recursive: true, force: true });
      }
    });

    it('injects the tunnel path and the handler mode', async () => {
      projectDir = realFs.mkdtempSync(path.join(realOs.tmpdir(), 'sentry-nextjs-webpack-tunnel-'));
      realFs.mkdirSync(path.join(projectDir, 'app/sentry-tunnel'), { recursive: true });
      realFs.writeFileSync(path.join(projectDir, 'app/sentry-tunnel/route.ts'), '');
      cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(projectDir);
      vi.mocked(fs.statSync).mockImplementation(realFs.statSync);

      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig: userNextConfig,
        incomingWebpackConfig: clientWebpackConfig,
        incomingWebpackBuildContext: clientBuildContext,
        sentryBuildTimeOptions: { tunnelRoute: '/monitoring' },
      });

      const valueInjectionLoader = finalWebpackConfig.module.rules
        .flatMap(rule => rule.use ?? [])
        .find(loader => String(loader.loader).endsWith('valueInjectionLoader.js'));
      expect(valueInjectionLoader?.options).toMatchObject({
        values: { _sentryTunnelRoute: '/monitoring' },
      });
    });
  });
});

describe('basePath value injection', () => {
  it.each([
    ['server', serverWebpackConfig, serverBuildContext],
    ['edge', serverWebpackConfig, edgeBuildContext],
  ])(
    'injects the base path into production %s builds',
    async (_target, incomingWebpackConfig, incomingWebpackBuildContext) => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig: { ...userNextConfig, basePath: '/docs' },
        incomingWebpackConfig,
        incomingWebpackBuildContext,
      });

      const valueInjectionLoader = finalWebpackConfig.module.rules
        .flatMap(rule => rule.use ?? [])
        .find(loader => String(loader.loader).endsWith('valueInjectionLoader.js'));
      expect(valueInjectionLoader?.options).toMatchObject({ values: { _sentryBasePath: '/docs' } });
    },
  );
});

describe('release value injection', () => {
  function getInjectedValues(config: Awaited<ReturnType<typeof materializeFinalWebpackConfig>>): unknown {
    return config.module.rules
      .flatMap(rule => rule.use ?? [])
      .find(loader => String(loader.loader).endsWith('valueInjectionLoader.js'))?.options;
  }

  it('injects the release into the client bundle by default', async () => {
    const finalWebpackConfig = await materializeFinalWebpackConfig({
      exportedNextConfig: userNextConfig,
      incomingWebpackConfig: clientWebpackConfig,
      incomingWebpackBuildContext: clientBuildContext,
      releaseName: 'my-release',
    });

    expect(getInjectedValues(finalWebpackConfig)).toMatchObject({ values: { SENTRY_RELEASE: { id: 'my-release' } } });
  });

  it('keeps the release out of the client bundle with `release.inject: false`', async () => {
    const finalWebpackConfig = await materializeFinalWebpackConfig({
      exportedNextConfig: userNextConfig,
      incomingWebpackConfig: clientWebpackConfig,
      incomingWebpackBuildContext: clientBuildContext,
      releaseName: 'my-release',
      sentryBuildTimeOptions: { release: { inject: false } },
    });

    expect(getInjectedValues(finalWebpackConfig)).toMatchObject({ values: { SENTRY_RELEASE: undefined } });
  });

  it('injects `deterministicPrerenders` into the server build only', async () => {
    const sentryBuildTimeOptions = { deterministicPrerenders: true };
    const serverConfig = await materializeFinalWebpackConfig({
      exportedNextConfig: userNextConfig,
      incomingWebpackConfig: serverWebpackConfig,
      incomingWebpackBuildContext: serverBuildContext,
      sentryBuildTimeOptions,
    });
    const clientConfig = await materializeFinalWebpackConfig({
      exportedNextConfig: userNextConfig,
      incomingWebpackConfig: clientWebpackConfig,
      incomingWebpackBuildContext: clientBuildContext,
      sentryBuildTimeOptions,
    });

    expect(getInjectedValues(serverConfig)).toMatchObject({ values: { _sentryDeterministicPrerenders: 'true' } });
    expect(getInjectedValues(clientConfig)).toEqual({
      values: expect.not.objectContaining({ _sentryDeterministicPrerenders: expect.anything() }),
    });
  });

  it.each([
    ['server', serverBuildContext],
    ['edge', edgeBuildContext],
  ])(
    'injects the release into %s builds with `release.inject: false`',
    async (_target, incomingWebpackBuildContext) => {
      const finalWebpackConfig = await materializeFinalWebpackConfig({
        exportedNextConfig: userNextConfig,
        incomingWebpackConfig: serverWebpackConfig,
        incomingWebpackBuildContext,
        releaseName: 'my-release',
        sentryBuildTimeOptions: { release: { inject: false } },
      });

      expect(getInjectedValues(finalWebpackConfig)).toMatchObject({ values: { _sentryRelease: 'my-release' } });
    },
  );
});
