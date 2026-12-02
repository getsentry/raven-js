// @vitest-environment node
import type { SentryVitePluginInternalOptions } from '@sentry/bundler-plugins/vite';
import type { UserConfig } from 'vite';
import type { SentryTanstackStartOptions } from '../../src/vite/sentryTanstackStart';
import { mergeConfig } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'path';
import {
  createSourceMapState,
  getUpdatedSourceMapSettings,
  makeAddSentryVitePlugin,
  makeEnableSourceMapsVitePlugin,
  rewriteTanstackStartSource,
} from '../../src/vite/sourceMaps';

// Sentry only turns source maps on when the plugin can upload them.
beforeEach(() => {
  vi.stubEnv('SENTRY_AUTH_TOKEN', 'token');
  vi.stubEnv('SENTRY_ORG', 'org');
  vi.stubEnv('SENTRY_PROJECT', 'project');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const mockedSentryVitePlugin = {
  name: 'sentry-vite-debug-id-upload-plugin',
  writeBundle: vi.fn(),
};

let sentryVitePluginOptions: SentryVitePluginInternalOptions | undefined;

const sentryVitePluginSpy = vi.fn((options: SentryVitePluginInternalOptions) => {
  sentryVitePluginOptions = options;
  return [mockedSentryVitePlugin];
});

vi.mock('@sentry/bundler-plugins/vite', () => ({
  sentryVitePlugin: (options: SentryVitePluginInternalOptions) => sentryVitePluginSpy(options),
}));

beforeEach(() => {
  vi.clearAllMocks();
  sentryVitePluginOptions = undefined;
});

describe('makeEnableSourceMapsVitePlugin()', () => {
  it('returns a plugin to enable source maps', () => {
    const sourceMapsConfigPlugins = makeEnableSourceMapsVitePlugin({});
    const enableSourceMapPlugin = sourceMapsConfigPlugins[0];

    expect(enableSourceMapPlugin?.name).toEqual('sentry-tanstackstart-react-source-maps');
    expect(enableSourceMapPlugin?.apply).toEqual('build');
    expect(enableSourceMapPlugin?.enforce).toEqual('post');
    expect(enableSourceMapPlugin?.config).toEqual(expect.any(Function));

    expect(sourceMapsConfigPlugins).toHaveLength(1);
  });

  it.each([
    { label: 'the user set no source maps', userConfig: {}, expected: true },
    { label: 'the user set `build.sourcemap`', userConfig: { build: { sourcemap: true } }, expected: false },
    { label: 'the user set `build.sourcemap: false`', userConfig: { build: { sourcemap: false } }, expected: false },
    {
      label: 'the user set `build.rolldownOptions.output.sourcemap`',
      userConfig: { build: { rolldownOptions: { output: { sourcemap: true } } } },
      expected: false,
    },
    {
      label: "an environment output sets `sourcemap: 'hidden'`",
      userConfig: { environments: { client: { build: { rolldownOptions: { output: { sourcemap: 'hidden' } } } } } },
      expected: true,
    },
    {
      label: 'an environment output sets `sourcemap: true`',
      userConfig: { environments: { client: { build: { rollupOptions: { output: { sourcemap: true } } } } } },
      expected: true,
    },
  ] as const)('records whether it enabled the source maps when $label', ({ userConfig, expected }) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const state = { ...createSourceMapState(), sdkEnabledSourceMaps: !expected };
    const plugin = makeEnableSourceMapsVitePlugin({}, state)[0]!;
    (plugin.config as (config: UserConfig) => UserConfig)(structuredClone(userConfig) as UserConfig);

    expect(state.sdkEnabledSourceMaps).toBe(expected);
  });

  it.each([undefined, false, true, 'hidden', 'inline'] as const)(
    'preserves user config without duplicating arrays when sourcemap is %s',
    sourcemap => {
      const plugin = makeEnableSourceMapsVitePlugin({})[0]!;
      const configHook = plugin.config as (config: UserConfig) => UserConfig;
      const userConfig: UserConfig = {
        optimizeDeps: { include: ['react'] },
        build: {
          sourcemap,
          outDir: 'custom-dist',
          rollupOptions: { plugins: [{ name: 'asset-transform' }] },
        },
      };

      const merged = mergeConfig(userConfig, configHook(userConfig));

      expect(merged).toEqual({
        optimizeDeps: { include: ['react'] },
        build: {
          sourcemap: sourcemap ?? 'hidden',
          outDir: 'custom-dist',
          rollupOptions: { plugins: [{ name: 'asset-transform' }] },
          rolldownOptions: { plugins: [{ name: 'asset-transform' }] },
        },
      });
    },
  );
});

describe('makeAddSentryVitePlugin()', () => {
  it('passes user-specified vite plugin options to vite plugin', () => {
    const errorHandler = vi.fn();
    makeAddSentryVitePlugin({
      org: 'my-org',
      authToken: 'my-token',
      sentryUrl: 'https://custom.sentry.io',
      headers: { 'X-Custom-Header': 'value' },
      silent: true,
      errorHandler,
      release: {
        name: 'my-release',
        inject: true,
        create: true,
        finalize: true,
        dist: 'dist-1',
      },
      sourcemaps: {
        assets: ['dist/**/*.js'],
        disable: false,
        ignore: ['node_modules/**'],
        filesToDeleteAfterUpload: ['baz/*.js'],
      },
      bundleSizeOptimizations: {
        excludeTracing: true,
      },
    });

    expect(sentryVitePluginOptions?.sourcemaps?.filesToDeleteAfterUpload).toEqual(['baz/*.js']);

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        org: 'my-org',
        authToken: 'my-token',
        url: 'https://custom.sentry.io',
        headers: { 'X-Custom-Header': 'value' },
        silent: true,
        errorHandler,
        release: {
          name: 'my-release',
          inject: true,
          create: true,
          finalize: true,
          dist: 'dist-1',
        },
        bundleSizeOptimizations: {
          excludeTracing: true,
        },
      }),
    );
  });

  it('passes moduleMetadata and sourcemaps hooks to sentryVitePlugin', () => {
    const rewriteSources = (source: string): string => source;
    const resolveSourceMap = (artifactPath: string): string => `${artifactPath}.map`;

    makeAddSentryVitePlugin({
      moduleMetadata: { team: 'sdk' },
      sourcemaps: { rewriteSources, resolveSourceMap },
    });

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        moduleMetadata: { team: 'sdk' },
        sourcemaps: expect.objectContaining({ rewriteSources, resolveSourceMap }),
      }),
    );
  });

  it('passes applicationKey to sentryVitePlugin', () => {
    makeAddSentryVitePlugin({
      applicationKey: 'my-app-key',
    });

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationKey: 'my-app-key',
      }),
    );
  });

  it.each([
    { name: 'client', consumer: 'client', expected: true },
    { name: 'ssr', consumer: 'server', expected: false },
    { name: 'nitro', consumer: 'server', expected: true },
  ] as const)(
    'applies the Sentry Vite plugin to the $name environment of a Nitro build: $expected',
    ({ name, consumer, expected }) => {
      const sentryPlugin = makeAddSentryVitePlugin({}).find(plugin => plugin.name === mockedSentryVitePlugin.name);
      const environment = { name, config: { consumer, environments: { client: {}, ssr: {}, nitro: {} } } };

      expect(sentryPlugin).toBeDefined();
      expect((sentryPlugin?.applyToEnvironment as unknown as (env: typeof environment) => boolean)(environment)).toBe(
        expected,
      );
    },
  );

  describe('sdkDeleteSourceMaps', () => {
    /** Calls the option like the bundler plugin, which passes an environment with its own setting. */
    function decide(environment?: string): boolean | undefined {
      const { sdkDeleteSourceMaps } = sentryVitePluginOptions?.sourcemaps ?? {};
      return typeof sdkDeleteSourceMaps === 'function' ? sdkDeleteSourceMaps(environment) : sdkDeleteSourceMaps;
    }

    it('reads the state when the bundler plugin decides, not when the plugin is created', () => {
      const state = createSourceMapState();
      makeAddSentryVitePlugin({}, state);

      expect(decide()).toBeUndefined();
      state.sdkEnabledSourceMaps = true;
      expect(decide()).toBe(true);
    });

    it.each([
      {
        label: 'the SDK enabled the top-level source maps',
        state: { sdkEnabledSourceMaps: true, sdkEnabledNitroSourceMaps: false },
        expected: { top: true, ssr: undefined, nitro: undefined },
      },
      {
        label: 'the SDK enabled the Nitro source maps',
        state: { sdkEnabledSourceMaps: false, sdkEnabledNitroSourceMaps: true },
        expected: { top: undefined, ssr: undefined, nitro: true },
      },
      {
        label: 'the SDK enabled both',
        state: { sdkEnabledSourceMaps: true, sdkEnabledNitroSourceMaps: true },
        expected: { top: true, ssr: undefined, nitro: true },
      },
      {
        label: 'the user enabled all source maps',
        state: { sdkEnabledSourceMaps: false, sdkEnabledNitroSourceMaps: false },
        expected: { top: undefined, ssr: undefined, nitro: undefined },
      },
    ])('asks for deletion of the source maps the SDK enabled when $label', ({ state, expected }) => {
      makeAddSentryVitePlugin({}, state);

      expect({ top: decide(), ssr: decide('ssr'), nitro: decide('nitro') }).toEqual(expected);
    });

    // A client environment with its own setting was set by the user, because the SDK sets only the top level.
    it('keeps the source maps of an environment that the user configured', () => {
      makeAddSentryVitePlugin({}, { sdkEnabledSourceMaps: true, sdkEnabledNitroSourceMaps: true });

      expect(decide('client')).toBeUndefined();
    });

    it.each([
      [true, false, undefined],
      [false, true, true],
    ])(
      'ignores a user-set `deleteSourcemapsAfterUpload: %s` (SDK enabled the maps: %s)',
      (value, sdkEnabled, expected) => {
        makeAddSentryVitePlugin(
          { sourcemaps: { deleteSourcemapsAfterUpload: value } },
          { sdkEnabledSourceMaps: sdkEnabled, sdkEnabledNitroSourceMaps: sdkEnabled },
        );

        expect(sentryVitePluginOptions?.sourcemaps?.deleteSourcemapsAfterUpload).toBeUndefined();
        expect([decide(), decide('ssr'), decide('nitro')]).toEqual([expected, undefined, expected]);
      },
    );

    it('passes the new source map options through', () => {
      makeAddSentryVitePlugin({ sourcemaps: { upload: false, injectDebugIds: true, delete: false } });

      expect(sentryVitePluginOptions?.sourcemaps).toEqual(
        expect.objectContaining({ upload: false, injectDebugIds: true, delete: false }),
      );
    });

    it.each([{ delete: true }, { delete: false, deleteSourcemapsAfterUpload: true }] as const)(
      'passes no `deleteSourcemapsAfterUpload` and no `sdkDeleteSourceMaps` with %j',
      sourcemaps => {
        makeAddSentryVitePlugin({ sourcemaps }, { sdkEnabledSourceMaps: true, sdkEnabledNitroSourceMaps: true });

        expect(sentryVitePluginOptions?.sourcemaps?.deleteSourcemapsAfterUpload).toBeUndefined();
        expect(sentryVitePluginOptions?.sourcemaps?.sdkDeleteSourceMaps).toBeUndefined();
      },
    );

    it.each([[['dist/**/*.map']], [[]]])(
      'lets a user-set `filesToDeleteAfterUpload: %j` replace the deletion',
      files => {
        makeAddSentryVitePlugin(
          { sourcemaps: { filesToDeleteAfterUpload: files } },
          { sdkEnabledSourceMaps: true, sdkEnabledNitroSourceMaps: true },
        );

        expect(sentryVitePluginOptions?.sourcemaps?.filesToDeleteAfterUpload).toEqual(files);
        expect([decide(), decide('ssr'), decide('nitro')]).toEqual([undefined, undefined, undefined]);
      },
    );
  });

  it('passes rewriteSources to the vite plugin', () => {
    const customRewrite = (source: string) => source.replace(/^src\//, '');
    makeAddSentryVitePlugin({
      org: 'my-org',
      authToken: 'my-token',
      sourcemaps: {
        rewriteSources: customRewrite,
      },
    });

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcemaps: expect.objectContaining({
          rewriteSources: customRewrite,
        }),
      }),
    );
  });

  it('rewrites sources with the TanStack Start hook by default', () => {
    makeAddSentryVitePlugin({});

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcemaps: expect.objectContaining({ rewriteSources: rewriteTanstackStartSource }),
      }),
    );
  });

  it('sets the correct metaFramework in telemetry options', () => {
    makeAddSentryVitePlugin({
      org: 'my-org',
      authToken: 'my-token',
    });

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        _metaOptions: {
          telemetry: {
            metaFramework: 'tanstackstart-react',
          },
        },
      }),
    );
  });

  it('passes reactComponentAnnotation options to the vite plugin', () => {
    makeAddSentryVitePlugin({
      reactComponentAnnotation: {
        enabled: true,
        ignoredComponents: ['MyIgnoredComponent'],
      },
    });

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        reactComponentAnnotation: {
          enabled: true,
          ignoredComponents: ['MyIgnoredComponent'],
        },
      }),
    );
  });

  it("leaves out the bundler plugin's transform plugin, because the SDK adds its own", () => {
    sentryVitePluginSpy.mockReturnValueOnce([mockedSentryVitePlugin, { name: 'sentry-vite-transform' }] as never);

    const plugins = makeAddSentryVitePlugin({ reactComponentAnnotation: { enabled: true } });

    expect(plugins.map(plugin => plugin.name)).toEqual(['sentry-vite-debug-id-upload-plugin']);
  });

  it('passes undefined reactComponentAnnotation values when not configured', () => {
    makeAddSentryVitePlugin({});

    expect(sentryVitePluginSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        reactComponentAnnotation: {
          enabled: undefined,
          ignoredComponents: undefined,
        },
      }),
    );
  });
});

describe('getUpdatedSourceMapSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('should keep sourcemap as false and emit warning when explicitly disabled', () => {
    const result = getUpdatedSourceMapSettings({ build: { sourcemap: false } });

    expect(result).toBe(false);
    // eslint-disable-next-line no-console
    expect(console.warn).toHaveBeenCalled();
  });

  it.each([
    ['hidden', 'hidden'],
    ['inline', 'inline'],
    [true, true],
  ] as const)('should keep sourcemap as %s when explicitly set', (input, expected) => {
    const result = getUpdatedSourceMapSettings({ build: { sourcemap: input } });

    expect(result).toBe(expected);
  });

  it.each([true, false, 'hidden'] as const)(
    'should keep `build.sourcemap` unset when `build.rolldownOptions.output.sourcemap` is %s',
    sourcemap => {
      const result = getUpdatedSourceMapSettings(
        { build: { rolldownOptions: { output: { sourcemap } } } },
        { debug: true },
      );

      expect(result).toBeUndefined();
      // eslint-disable-next-line no-console
      expect(console.log).toHaveBeenCalledWith(
        '[Sentry] We discovered `vite.build.rolldownOptions.output.sourcemap`, which overrides `vite.build.sourcemap`. Sentry will keep this source map setting.',
      );
    },
  );

  it('should set sourcemap to hidden when not configured', () => {
    const result = getUpdatedSourceMapSettings({});

    expect(result).toBe('hidden');
  });

  it.each([true, false])('should set sourcemap to hidden with `sourcemaps.delete: %s`', value => {
    expect(getUpdatedSourceMapSettings({}, { sourcemaps: { delete: value } })).toBe('hidden');
  });

  it.each<[Record<string, string>, SentryTanstackStartOptions, 'hidden' | undefined]>([
    [{ SENTRY_AUTH_TOKEN: '' }, {}, undefined],
    [{ SENTRY_ORG: '' }, {}, undefined],
    [{ SENTRY_PROJECT: '' }, {}, undefined],
    [{ SENTRY_AUTH_TOKEN: '' }, { authToken: 'token' }, 'hidden'],
    [{ SENTRY_ORG: '', SENTRY_AUTH_TOKEN: 'sntrys_token' }, {}, 'hidden'],
    [{ SENTRY_AUTH_TOKEN: '' }, { sourcemaps: { delete: false } }, 'hidden'],
    [{ SENTRY_AUTH_TOKEN: '' }, { sourcemaps: { upload: false, delete: false } }, 'hidden'],
  ])('with the environment %j and the options %j it sets unset source maps to %s', (env, options, expected) => {
    for (const [key, value] of Object.entries(env)) {
      vi.stubEnv(key, value);
    }
    expect(getUpdatedSourceMapSettings({}, options)).toBe(expected);
  });

  it.each([
    [undefined, 'removed from'],
    [true, 'removed from'],
    [false, 'kept in'],
  ] as const)('should log where the source maps go with `sourcemaps.delete: %s`', (value, expected) => {
    getUpdatedSourceMapSettings({}, { debug: true, sourcemaps: { delete: value } });

    // eslint-disable-next-line no-console
    expect(console.log).toHaveBeenCalledWith(
      `[Sentry] Enabled source map generation in the build options with \`vite.build.sourcemap: 'hidden'\`. The source maps will be ${expected} the build output.`,
    );
  });

  it('should keep an explicit setting with `sourcemaps.delete: true`', () => {
    expect(getUpdatedSourceMapSettings({ build: { sourcemap: true } }, { sourcemaps: { delete: true } })).toBe(true);
  });
});

describe('rewriteTanstackStartSource', () => {
  const projectRoot = path.resolve('/projects/shop');

  beforeEach(() => {
    vi.spyOn(process, 'cwd').mockReturnValue(projectRoot);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    {
      label: 'a server function split from a route',
      source: '../../../src/routes/index.tsx?tss-serverfn-split',
      mapDir: '.output/server/_ssr',
      expected: 'src/routes/index.tsx',
    },
    {
      label: 'a route component split for the client',
      source: '../../../src/routes/users.$userId.tsx?tsr-split=component',
      mapDir: '.output/public/assets',
      expected: 'src/routes/users.$userId.tsx',
    },
    {
      label: 'a dependency',
      source: '../../node_modules/.pnpm/h3@2.0.2/node_modules/h3/dist/index.mjs',
      mapDir: '.output/server',
      expected: 'node_modules/.pnpm/h3@2.0.2/node_modules/h3/dist/index.mjs',
    },
    {
      label: 'a source that climbs fewer directories than the map is deep',
      source: '../shared/format-price.ts',
      mapDir: '.output/server/chunks/build',
      expected: '.output/server/chunks/shared/format-price.ts',
    },
  ])('makes the path of $label relative to the project root', ({ source, mapDir, expected }) => {
    expect(rewriteTanstackStartSource(source, {}, { mapDir: path.join(projectRoot, mapDir) })).toBe(expected);
  });

  it('keeps sources that are no file paths', () => {
    const mapDir = path.join(projectRoot, '.output/server');

    expect(rewriteTanstackStartSource('virtual:#nitro/virtual/plugins', {}, { mapDir })).toBe(
      'virtual:#nitro/virtual/plugins',
    );
  });

  it('resolves sources from the project root without a map directory', () => {
    expect(rewriteTanstackStartSource('src/routes/index.tsx?tss-serverfn-split', {})).toBe('src/routes/index.tsx');
  });
});
