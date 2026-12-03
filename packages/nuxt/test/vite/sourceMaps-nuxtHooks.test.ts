import type { Nuxt } from '@nuxt/schema';
import type * as BundlerPluginsCore from '@sentry/bundler-plugins/core';
import type { SentryVitePluginInternalOptions } from '@sentry/bundler-plugins/vite';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ConfigEnv, Plugin, UserConfig } from 'vite';
import { afterAll, afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { NUXT_RELEASE_RUNTIME_CONFIG_KEY, setupSourceMaps } from '../../src/vite/sourceMaps';
import type { SourceMapSetting } from '../../src/vite/sourceMapSettings';

const {
  capturedViteOptions,
  mockSentryVitePlugin,
  mockSentryRollupPlugin,
  mockDeleteArtifacts,
  mockCreateSentryBuildPluginManager,
} = vi.hoisted(() => {
  const deleteArtifacts = vi.fn().mockResolvedValue(undefined);
  const captured: { options?: SentryVitePluginInternalOptions } = {};

  return {
    capturedViteOptions: captured,
    mockSentryVitePlugin: vi.fn((options: SentryVitePluginInternalOptions) => {
      captured.options = options;
      return [{ name: 'sentry-vite-plugin' }];
    }),
    mockSentryRollupPlugin: vi.fn(() => ({ name: 'sentry-rollup-plugin' })),
    mockDeleteArtifacts: deleteArtifacts,
    mockCreateSentryBuildPluginManager: vi.fn(() => ({ deleteArtifacts })),
  };
});

vi.mock('@sentry/bundler-plugins/core', async importOriginal => ({
  ...(await importOriginal<typeof BundlerPluginsCore>()),
  createSentryBuildPluginManager: mockCreateSentryBuildPluginManager,
}));
vi.mock('@sentry/bundler-plugins/vite', () => ({ sentryVitePlugin: mockSentryVitePlugin }));
vi.mock('@sentry/bundler-plugins/rollup', () => ({ sentryRollupPlugin: mockSentryRollupPlugin }));

function createMockAddVitePlugin() {
  const capturedPlugins: Plugin[] = [];

  const mockAddVitePlugin = vi.fn((plugins: Plugin[]) => {
    capturedPlugins.push(...plugins);
  });

  return {
    mockAddVitePlugin,
    getValidationPlugin: () =>
      capturedPlugins.find(plugin => plugin.name === 'sentry-nuxt-source-map-validation') ?? null,
  };
}

type HookCallback = (...args: unknown[]) => void | Promise<void>;

/** Nitro's output directories of the `node-server` preset, relative to the working directory. */
const NODE_SERVER_OUTPUT = { publicDir: '.output/public', serverDir: '.output/server' };

function createMockNitro(options: { dev?: boolean; output?: { publicDir: string; serverDir: string } } = {}) {
  const output = options.output ?? NODE_SERVER_OUTPUT;
  return {
    options: {
      dev: options.dev ?? false,
      output: {
        publicDir: path.join(process.cwd(), output.publicDir),
        serverDir: path.join(process.cwd(), output.serverDir),
      },
      rollupConfig: { plugins: [{ name: 'sentry-rollup-plugin' }] as unknown },
    },
  };
}

function createMockNuxt(options: {
  _prepare?: boolean;
  dev?: boolean;
  sourcemap?: SourceMapSetting | { server?: SourceMapSetting; client?: SourceMapSetting };
  builder?: string;
}) {
  const hooks: Record<string, HookCallback[]> = {};

  return {
    options: {
      _prepare: options._prepare ?? false,
      dev: options.dev ?? false,
      sourcemap: options.sourcemap ?? { server: undefined, client: undefined },
      builder: options.builder,
      rootDir: '/app',
      runtimeConfig: { public: {} as Record<string, unknown> },
    },
    hook: (name: string, callback: HookCallback) => {
      hooks[name] = hooks[name] || [];
      hooks[name].push(callback);
    },
    // Helper to trigger hooks in tests
    triggerHook: async (name: string, ...args: unknown[]) => {
      const callbacks = hooks[name] || [];
      for (const callback of callbacks) {
        await callback(...args);
      }
    },
  };
}

describe('setupSourceMaps hooks', () => {
  const defaultFilesToDeleteAfterUpload = ['.output/server/**/*.map'];

  const consoleLogSpy = vi.spyOn(console, 'log');
  const consoleWarnSpy = vi.spyOn(console, 'warn');

  afterAll(() => {
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
  });

  beforeEach(() => {
    consoleLogSpy.mockClear();
    consoleWarnSpy.mockClear();
    mockSentryVitePlugin.mockClear();
    mockSentryRollupPlugin.mockClear();
    mockCreateSentryBuildPluginManager.mockClear();
    mockDeleteArtifacts.mockClear();
    capturedViteOptions.options = undefined;
    vi.stubEnv('SENTRY_AUTH_TOKEN', 'token');
    vi.stubEnv('SENTRY_ORG', 'org');
    vi.stubEnv('SENTRY_PROJECT', 'project');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('removed `unstable_sentryBundlerPluginOptions`', () => {
    // `getPluginOptions` runs once per bundler (Vite and Nitro's Rollup), so warning there emitted
    // the same message twice. This pins it to exactly one.
    it('warns exactly once, even though both bundler plugins are set up', async () => {
      const mockNuxt = createMockNuxt({});
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps(
        // @ts-expect-error - removed in v11, but JS configs get no type checking
        { unstable_sentryBundlerPluginOptions: { org: 'override-org' } },
        mockNuxt as unknown as Nuxt,
        mockAddVitePlugin,
      );
      await mockNuxt.triggerHook('nitro:config', { rollupConfig: {} });

      const removalWarnings = consoleWarnSpy.mock.calls.filter(([message]) =>
        String(message).includes('unstable_sentryBundlerPluginOptions'),
      );
      expect(removalWarnings).toHaveLength(1);
    });

    it('does not warn for a config without removed options', async () => {
      const mockNuxt = createMockNuxt({});
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ org: 'my-org' }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);

      expect(consoleWarnSpy).not.toHaveBeenCalledWith(expect.stringContaining('unstable_'));
    });
  });

  describe('vite plugin registration', () => {
    it('adds the source map validation plugin to the client and server builds', async () => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);

      expect(mockAddVitePlugin).toHaveBeenCalledWith(
        [expect.objectContaining({ name: 'sentry-nuxt-source-map-validation' })],
        { dev: false, build: true },
      );
    });

    it('adds the Sentry Vite plugin to the client build only', async () => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);

      expect(mockAddVitePlugin).toHaveBeenCalledTimes(2);
      expect(mockAddVitePlugin).toHaveBeenCalledWith([{ name: 'sentry-vite-plugin' }], {
        dev: false,
        build: true,
        server: false,
      });
    });

    // The Vite server runs no Nitro, so no Rollup plugin uploads the server maps.
    it('adds a Sentry Vite plugin for the server build on the Vite server', async () => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ release: { name: '1.2.3' } }, mockNuxt as unknown as Nuxt, mockAddVitePlugin, true, true);

      expect(mockAddVitePlugin).toHaveBeenCalledWith([{ name: 'sentry-vite-plugin' }], {
        dev: false,
        build: true,
        server: false,
      });
      expect(mockAddVitePlugin).toHaveBeenCalledWith([{ name: 'sentry-vite-plugin' }], {
        dev: false,
        build: true,
        client: false,
      });
      // The client config plugin hands the release to the browser SDK only, so the server bundle needs it.
      expect(mockSentryVitePlugin).toHaveBeenLastCalledWith(
        expect.objectContaining({ release: expect.not.objectContaining({ inject: false }) }),
      );
    });

    it.each([
      {
        label: 'prepare mode',
        nuxtOptions: { _prepare: true },
      },
      {
        label: 'dev mode',
        nuxtOptions: { dev: true },
      },
    ])('does not add plugins to vite config in $label', async ({ nuxtOptions }) => {
      const mockNuxt = createMockNuxt(nuxtOptions);
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      expect(mockAddVitePlugin).not.toHaveBeenCalled();
    });

    it('does not add plugins when source maps are disabled via `sourcemaps.disable`', async () => {
      const mockNuxt = createMockNuxt({});
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ sourcemaps: { disable: true } }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      expect(mockAddVitePlugin).not.toHaveBeenCalled();
    });
  });

  describe('sentry vite plugin calls', () => {
    it('calls sentryVitePlugin in production mode', async () => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);

      expect(mockSentryVitePlugin).toHaveBeenCalled();
    });

    it.each([
      { label: 'prepare mode', nuxtOptions: { _prepare: true }, viteMode: 'production' as const },
      { label: 'dev mode', nuxtOptions: { dev: true }, viteMode: 'development' as const },
    ])('does not call sentryVitePlugin in $label', async ({ nuxtOptions }) => {
      const mockNuxt = createMockNuxt(nuxtOptions);
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);

      expect(mockSentryVitePlugin).not.toHaveBeenCalled();
    });
  });

  describe('client release', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('passes the configured release to the client through the public runtime config', () => {
      const mockNuxt = createMockNuxt({});

      setupSourceMaps({ release: { name: '1.2.3' } }, mockNuxt as unknown as Nuxt, vi.fn(), true);

      expect(mockNuxt.options.runtimeConfig.public).toEqual({ [NUXT_RELEASE_RUNTIME_CONFIG_KEY]: '1.2.3' });
    });

    it('falls back to the `SENTRY_RELEASE` environment variable, like the bundler plugin', () => {
      vi.stubEnv('SENTRY_RELEASE', 'env-release');
      const mockNuxt = createMockNuxt({});

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn(), true);

      expect(mockNuxt.options.runtimeConfig.public).toEqual({ [NUXT_RELEASE_RUNTIME_CONFIG_KEY]: 'env-release' });
    });

    it('passes the resolved release name to the client plugin so the upload matches the runtime config', () => {
      vi.stubEnv('SENTRY_RELEASE', 'env-release');
      const mockNuxt = createMockNuxt({});

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn(), true);

      expect(mockSentryVitePlugin).toHaveBeenCalledWith(
        expect.objectContaining({ release: { name: 'env-release', inject: false } }),
      );
    });

    it('turns off release injection in the client build only', async () => {
      const mockNuxt = createMockNuxt({});

      setupSourceMaps({ release: { name: '1.2.3' } }, mockNuxt as unknown as Nuxt, vi.fn(), true);
      await mockNuxt.triggerHook('nitro:config', { rollupConfig: {} });

      expect(mockSentryVitePlugin).toHaveBeenCalledWith(
        expect.objectContaining({ release: { name: '1.2.3', inject: false } }),
      );
      expect(mockSentryRollupPlugin).toHaveBeenCalledWith(expect.objectContaining({ release: { name: '1.2.3' } }));
    });

    it('gives the client no release when the user turned off `release.inject`', () => {
      const mockNuxt = createMockNuxt({});

      setupSourceMaps({ release: { name: '1.2.3', inject: false } }, mockNuxt as unknown as Nuxt, vi.fn(), true);

      expect(mockNuxt.options.runtimeConfig.public).toEqual({});
      expect(mockSentryVitePlugin).toHaveBeenCalledWith(
        expect.objectContaining({ release: { name: '1.2.3', inject: false } }),
      );
    });

    it('keeps release injection in the client build without a client config file', () => {
      const mockNuxt = createMockNuxt({});

      setupSourceMaps({ release: { name: '1.2.3' } }, mockNuxt as unknown as Nuxt, vi.fn(), false);

      expect(mockNuxt.options.runtimeConfig.public).toEqual({});
      expect(mockSentryVitePlugin).toHaveBeenCalledWith(expect.objectContaining({ release: { name: '1.2.3' } }));
    });

    it.each([
      { label: 'dev mode', nuxtOptions: { dev: true } },
      { label: 'prepare mode', nuxtOptions: { _prepare: true } },
    ])('gives the client no release in $label', ({ nuxtOptions }) => {
      const mockNuxt = createMockNuxt(nuxtOptions);

      setupSourceMaps({ release: { name: '1.2.3' } }, mockNuxt as unknown as Nuxt, vi.fn(), true);

      expect(mockNuxt.options.runtimeConfig.public).toEqual({});
    });
  });

  describe('shouldDeleteFilesFallback passed to getPluginOptions in Vite plugin', () => {
    it('does not pass fallback deletion patterns to the Vite plugin', async () => {
      const mockNuxt = createMockNuxt({
        _prepare: false,
        dev: false,
        sourcemap: { client: undefined, server: undefined },
      });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: false }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);

      expect(mockSentryVitePlugin).toHaveBeenCalledWith({
        applicationKey: undefined,
        org: 'org',
        project: 'project',
        authToken: 'token',
        telemetry: true,
        url: undefined,
        headers: undefined,
        debug: false,
        silent: false,
        errorHandler: undefined,
        bundleSizeOptimizations: undefined,
        release: { name: undefined },
        _metaOptions: { telemetry: { metaFramework: 'nuxt' } },
        sourcemaps: {
          disable: undefined,
          assets: undefined,
          ignore: undefined,
          filesToDeleteAfterUpload: undefined,
          sdkFilesToDeleteAfterUpload: undefined,
          deleteSourcemapsAfterUpload: undefined,
          sdkDeleteSourceMaps: expect.any(Function),
          rewriteSources: expect.any(Function),
        },
      });
    });

    it('sentryRollupPlugin is called without deletion globs when source maps are explicitly enabled', async () => {
      const mockNuxt = createMockNuxt({
        _prepare: false,
        dev: false,
        sourcemap: { client: true, server: true },
      });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: false }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      const nitroConfig = { rollupConfig: { plugins: [] as unknown[], output: {} }, dev: false };
      await mockNuxt.triggerHook('nitro:config', nitroConfig);

      expect(mockSentryRollupPlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          sourcemaps: expect.objectContaining({
            filesToDeleteAfterUpload: undefined,
            sdkFilesToDeleteAfterUpload: undefined,
          }),
        }),
      );
    });
  });

  describe('client source map deletion', () => {
    function getDeleteOption(environment?: string): boolean | undefined {
      const value = capturedViteOptions.options?.sourcemaps?.sdkDeleteSourceMaps;
      return typeof value === 'function' ? value(environment) : value;
    }

    // The Vite plugin reads the option in its `config` hook, which runs after `modules:done`.
    it('asks the Vite plugin to delete the client source maps Sentry enabled', async () => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: true } });

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');

      expect(mockNuxt.options.sourcemap).toEqual({ client: 'hidden', server: true });
      expect(getDeleteOption()).toBe(true);
      expect(capturedViteOptions.options?.sourcemaps?.filesToDeleteAfterUpload).toBeUndefined();
      expect(capturedViteOptions.options?.sourcemaps?.sdkFilesToDeleteAfterUpload).toBeUndefined();
    });

    // The plugin then also removes the maps of chunks that the user's `assets` or `ignore` leave out.
    it('asks the Vite plugin to delete the client source maps Sentry enabled with a narrowed upload', async () => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: true } });

      setupSourceMaps(
        { sourcemaps: { assets: ['.nuxt/dist/client/_nuxt/entry*'] } },
        mockNuxt as unknown as Nuxt,
        vi.fn(),
      );
      await mockNuxt.triggerHook('modules:done');

      expect(capturedViteOptions.options?.sourcemaps?.assets).toEqual(['.nuxt/dist/client/_nuxt/entry*']);
      expect(getDeleteOption()).toBe(true);
    });

    // With the Vite environment API, the plugin also decides for the server environments.
    it.each([
      { environment: undefined, expected: true },
      { environment: 'client', expected: true },
      { environment: 'ssr', expected: undefined },
      { environment: 'nitro', expected: undefined },
    ])('answers for the client only, in the $environment environment', async ({ environment, expected }) => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: true } });

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');

      expect(getDeleteOption(environment)).toBe(expected);
    });

    it.each([
      { label: 'Sentry enabled', server: undefined, sourcemaps: {}, expected: true },
      { label: 'Nuxt enabled', server: true, sourcemaps: {}, expected: undefined },
      { label: 'Nuxt enabled', server: true, sourcemaps: { delete: true }, expected: true },
      { label: 'Sentry enabled', server: undefined, sourcemaps: { delete: false }, expected: false },
      {
        label: 'Sentry enabled',
        server: undefined,
        sourcemaps: { filesToDeleteAfterUpload: 'x/**' },
        expected: undefined,
      },
    ] as const)(
      'on the Vite server, decides for the $label server maps in the ssr environment with $sourcemaps',
      async ({ server, sourcemaps, expected }) => {
        const mockNuxt = createMockNuxt({ sourcemap: { client: true, server } });

        setupSourceMaps({ sourcemaps }, mockNuxt as unknown as Nuxt, vi.fn(), false, true);
        await mockNuxt.triggerHook('modules:done');

        for (const environment of ['ssr', undefined]) {
          expect(getDeleteOption(environment)).toBe(expected);
        }
      },
    );

    it.each([['hidden'], [true], [false]] as const)(
      'keeps the client source maps of a `sourcemap.client: %s` the user set',
      async client => {
        const mockNuxt = createMockNuxt({ sourcemap: { client, server: true } });

        setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn());
        await mockNuxt.triggerHook('modules:done');

        expect(getDeleteOption()).toBeUndefined();
      },
    );

    it.each([
      { deleteSourcemapsAfterUpload: true, client: 'hidden' as const, expected: undefined },
      { deleteSourcemapsAfterUpload: false, client: undefined, expected: true },
    ])(
      'ignores a user-set `deleteSourcemapsAfterUpload: $deleteSourcemapsAfterUpload`',
      async ({ deleteSourcemapsAfterUpload, client, expected }) => {
        const mockNuxt = createMockNuxt({ sourcemap: { client, server: true } });

        setupSourceMaps({ sourcemaps: { deleteSourcemapsAfterUpload } }, mockNuxt as unknown as Nuxt, vi.fn());
        await mockNuxt.triggerHook('modules:done');

        expect(capturedViteOptions.options?.sourcemaps?.deleteSourcemapsAfterUpload).toBeUndefined();
        expect(getDeleteOption()).toBe(expected);
        expect(getDeleteOption('client')).toBe(expected);
        expect(getDeleteOption('ssr')).toBeUndefined();
      },
    );

    // Today's glob deleted these maps, also when the user uploads by hand.
    it('deletes the client source maps Sentry enabled when only the upload is disabled', async () => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: true } });

      setupSourceMaps({ sourcemaps: { disable: 'disable-upload' } }, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');

      expect(capturedViteOptions.options?.sourcemaps?.disable).toBe('disable-upload');
      expect(getDeleteOption()).toBe(true);
    });

    describe('with the new source map options', () => {
      async function runBuild(
        sourcemaps: NonNullable<Parameters<typeof setupSourceMaps>[0]['sourcemaps']>,
        sourcemap: { client?: SourceMapSetting; server?: SourceMapSetting } = {},
      ) {
        const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: undefined, ...sourcemap } });

        setupSourceMaps({ sourcemaps }, mockNuxt as unknown as Nuxt, vi.fn());
        await mockNuxt.triggerHook('modules:done');
        await mockNuxt.triggerHook('nitro:config', { rollupConfig: { plugins: [], output: {} }, dev: false });
        await mockNuxt.triggerHook('nitro:init', createMockNitro());
        await mockNuxt.triggerHook('close');

        return mockNuxt;
      }

      function expectFilesDeletedAfterBuild(sdkFilesToDeleteAfterUpload: string[]): void {
        expect(mockCreateSentryBuildPluginManager).toHaveBeenCalledWith(
          expect.objectContaining({ sourcemaps: expect.objectContaining({ sdkFilesToDeleteAfterUpload }) }),
          { buildTool: 'nuxt', loggerPrefix: '[Sentry Nuxt]' },
        );
      }

      it.each([{ upload: false }, { injectDebugIds: false }])(
        'adds the plugins, turns no source maps on and deletes none with %j',
        async sourcemaps => {
          const mockNuxt = await runBuild(sourcemaps);

          expect(mockNuxt.options.sourcemap).toEqual({ client: undefined, server: undefined });
          expect(mockSentryVitePlugin).toHaveBeenCalledWith(
            expect.objectContaining({ sourcemaps: expect.objectContaining(sourcemaps) }),
          );
          expect(mockSentryRollupPlugin).toHaveBeenCalledWith(
            expect.objectContaining({ sourcemaps: expect.objectContaining(sourcemaps) }),
          );
          expect(getDeleteOption()).toBeUndefined();
          expect(mockCreateSentryBuildPluginManager).not.toHaveBeenCalled();
        },
      );

      it('keeps the source maps of a manual upload with `upload: false` and `delete: false`', async () => {
        const mockNuxt = await runBuild({ upload: false, delete: false });

        expect(mockNuxt.options.sourcemap).toEqual({ client: 'hidden', server: 'hidden' });
        expect(getDeleteOption()).toBe(false);
        expect(mockCreateSentryBuildPluginManager).not.toHaveBeenCalled();
      });

      it('keeps the source maps Sentry enabled with `delete: false`, but deletes the user-set files', async () => {
        await runBuild({ delete: false, filesToDeleteAfterUpload: ['extra/**/*.map'] });

        expect(getDeleteOption()).toBe(false);
        expectFilesDeletedAfterBuild(['extra/**/*.map']);
      });

      it('deletes the source maps the user enabled with `delete: true`', async () => {
        await runBuild({ delete: true }, { client: true, server: true });

        expect(getDeleteOption()).toBe(true);
        expectFilesDeletedAfterBuild(['.output/server/**/*.map']);
      });

      it('deletes the user-set files next to the source maps with `delete: true`', async () => {
        await runBuild({ delete: true, filesToDeleteAfterUpload: ['extra/**/*.map'] });

        expectFilesDeletedAfterBuild(['.output/server/**/*.map', 'extra/**/*.map']);
      });

      // Nitro still needs the maps of the SSR build, so neither plugin gets the option itself.
      it.each([true, false])('applies `delete: %s` to the client environment only', async value => {
        await runBuild({ delete: value, deleteSourcemapsAfterUpload: !value });

        expect(capturedViteOptions.options?.sourcemaps?.delete).toBeUndefined();
        expect(getDeleteOption('client')).toBe(value);
        expect(getDeleteOption('ssr')).toBeUndefined();
        expect(mockSentryRollupPlugin).toHaveBeenCalledWith(
          expect.objectContaining({
            sourcemaps: expect.objectContaining({
              delete: undefined,
              deleteSourcemapsAfterUpload: undefined,
              sdkDeleteSourceMaps: false,
            }),
          }),
        );
      });
    });

    // A broad glob also matches the SSR build's maps, which Nitro still needs.
    it('applies only the user-set `filesToDeleteAfterUpload`, after the build', async () => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: true } });
      const filesToDeleteAfterUpload = ['.output/**/*.map'];

      setupSourceMaps({ sourcemaps: { filesToDeleteAfterUpload } }, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('close');

      expect(capturedViteOptions.options?.sourcemaps?.filesToDeleteAfterUpload).toBeUndefined();
      expect(capturedViteOptions.options?.sourcemaps?.sdkFilesToDeleteAfterUpload).toBeUndefined();
      expect(getDeleteOption()).toBeUndefined();
      expect(mockCreateSentryBuildPluginManager).toHaveBeenCalledWith(
        expect.objectContaining({
          sourcemaps: expect.objectContaining({ sdkFilesToDeleteAfterUpload: filesToDeleteAfterUpload }),
        }),
        { buildTool: 'nuxt', loggerPrefix: '[Sentry Nuxt]' },
      );
    });
  });

  describe('close hook', () => {
    it('deletes source maps after the build using fallback patterns', async () => {
      const mockNuxt = createMockNuxt({
        _prepare: false,
        dev: false,
        sourcemap: { client: undefined, server: undefined },
      });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: false }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('nitro:init', createMockNitro());
      await mockNuxt.triggerHook('close');

      expect(mockCreateSentryBuildPluginManager).toHaveBeenCalledWith(
        expect.objectContaining({
          sourcemaps: expect.objectContaining({ sdkFilesToDeleteAfterUpload: defaultFilesToDeleteAfterUpload }),
        }),
        { buildTool: 'nuxt', loggerPrefix: '[Sentry Nuxt]' },
      );
      expect(mockDeleteArtifacts).toHaveBeenCalledTimes(1);
    });

    it('keeps the server source maps that `nitro.rollupConfig.output.sourcemap` enables', async () => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: undefined } });
      const nitroConfig = { rollupConfig: { plugins: [] as unknown[], output: { sourcemap: true } }, dev: false };

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('nitro:config', nitroConfig);
      await mockNuxt.triggerHook('nitro:init', createMockNitro());
      await mockNuxt.triggerHook('close');

      expect(mockCreateSentryBuildPluginManager).not.toHaveBeenCalled();
    });

    it('uses user-provided deletion patterns after the build', async () => {
      const mockNuxt = createMockNuxt({
        _prepare: false,
        dev: false,
        sourcemap: { client: true, server: true },
      });
      const { mockAddVitePlugin } = createMockAddVitePlugin();
      const filesToDeleteAfterUpload = ['.output/**/*.map'];

      setupSourceMaps({ sourcemaps: { filesToDeleteAfterUpload } }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('close');

      expect(mockCreateSentryBuildPluginManager).toHaveBeenCalledWith(
        expect.objectContaining({
          sourcemaps: expect.objectContaining({ sdkFilesToDeleteAfterUpload: filesToDeleteAfterUpload }),
        }),
        { buildTool: 'nuxt', loggerPrefix: '[Sentry Nuxt]' },
      );
      expect(mockDeleteArtifacts).toHaveBeenCalledTimes(1);
    });

    it('does not create a manager when deletion is not configured', async () => {
      const mockNuxt = createMockNuxt({
        _prepare: false,
        dev: false,
        sourcemap: { client: true, server: true },
      });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('close');

      expect(mockCreateSentryBuildPluginManager).not.toHaveBeenCalled();
      expect(mockDeleteArtifacts).not.toHaveBeenCalled();
    });

    it.each([
      { label: 'prepare mode', nuxtOptions: { _prepare: true, dev: false } },
      { label: 'dev mode', nuxtOptions: { _prepare: false, dev: true } },
    ])('does not delete source maps in $label', async ({ nuxtOptions }) => {
      const mockNuxt = createMockNuxt(nuxtOptions);
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps(
        { sourcemaps: { filesToDeleteAfterUpload: ['.output/**/*.map'] } },
        mockNuxt as unknown as Nuxt,
        mockAddVitePlugin,
      );
      await mockNuxt.triggerHook('close');

      expect(mockCreateSentryBuildPluginManager).not.toHaveBeenCalled();
    });
  });

  describe('nitro:config hook', () => {
    it('adds sentryRollupPlugin to nitro rollup config in production mode', async () => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      const nitroConfig = { rollupConfig: { plugins: [] as unknown[], output: {} }, dev: false };
      await mockNuxt.triggerHook('nitro:config', nitroConfig);

      expect(mockSentryRollupPlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          injectModuleVersions: true,
          _metaOptions: { telemetry: { metaFramework: 'nuxt' }, projectRoot: '/app' },
        }),
      );
      expect(nitroConfig.rollupConfig.plugins.length).toBeGreaterThan(0);
    });

    it.each<{
      label: string;
      del: boolean;
      sourceMap: true | 'hidden' | 'inline';
      output: { sourcemap?: boolean };
      expected: unknown;
    }>([
      { label: 'switches visible server maps to hidden', del: true, sourceMap: true, output: {}, expected: 'hidden' },
      {
        label: 'keeps visible server maps without `delete: true`',
        del: false,
        sourceMap: true,
        output: {},
        expected: true,
      },
      { label: 'keeps hidden server maps', del: true, sourceMap: 'hidden', output: {}, expected: 'hidden' },
      { label: 'keeps inline server maps', del: true, sourceMap: 'inline', output: {}, expected: 'inline' },
      {
        label: 'keeps `nitro.sourceMap` when `rollupConfig.output.sourcemap` overrides it',
        del: true,
        sourceMap: true,
        output: { sourcemap: true },
        expected: true,
      },
    ])('$label', async ({ del, sourceMap, output, expected }) => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false, sourcemap: { server: sourceMap } });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ sourcemaps: { delete: del } }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      const nitroConfig = { rollupConfig: { plugins: [] as unknown[], output }, dev: false, sourceMap };
      await mockNuxt.triggerHook('nitro:config', nitroConfig);

      expect(nitroConfig.sourceMap).toBe(expected);
    });

    it.each([
      {
        label: 'prepare mode',
        nuxtOptions: { _prepare: true },
        nitroConfig: { rollupConfig: { plugins: [] }, dev: false },
      },
      { label: 'dev mode', nuxtOptions: { dev: true }, nitroConfig: { rollupConfig: { plugins: [] }, dev: true } },
    ])('does not add sentryRollupPlugin to nitro rollup config in $label', async ({ nuxtOptions, nitroConfig }) => {
      const mockNuxt = createMockNuxt(nuxtOptions);
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('nitro:config', nitroConfig);

      expect(mockSentryRollupPlugin).not.toHaveBeenCalled();
    });

    it('only adds sentryRollupPlugin for module versions when source maps are disabled', async () => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ sourcemaps: { disable: true }, debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      const nitroConfig = { rollupConfig: { plugins: [{ name: 'user-plugin' }] as unknown[] }, dev: false };
      await mockNuxt.triggerHook('nitro:config', nitroConfig);

      expect(mockSentryVitePlugin).not.toHaveBeenCalled();
      expect(mockSentryRollupPlugin).toHaveBeenCalledTimes(1);
      expect(mockSentryRollupPlugin).toHaveBeenCalledWith({
        debug: true,
        injectModuleVersions: true,
        _metaOptions: { projectRoot: '/app' },
        telemetry: false,
        sourcemaps: { upload: false, injectDebugIds: false },
        release: { inject: false, create: false, finalize: false, setCommits: false, deploy: false },
      });
      expect(nitroConfig.rollupConfig.plugins).toEqual([{ name: 'user-plugin' }, { name: 'sentry-rollup-plugin' }]);
    });

    it('does not add sentryRollupPlugin for module versions in dev mode when source maps are disabled', async () => {
      const mockNuxt = createMockNuxt({ dev: true });
      const { mockAddVitePlugin } = createMockAddVitePlugin();

      setupSourceMaps({ sourcemaps: { disable: true } }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('nitro:config', { rollupConfig: { plugins: [] }, dev: true });

      expect(mockSentryRollupPlugin).not.toHaveBeenCalled();
    });
  });

  describe('nitro:init hook', () => {
    const PUBLIC_MAP = '.output/public/_nuxt/entry.DxB3kLmA.js.map';
    const PUBLIC_CHUNK = '.output/public/_nuxt/entry.DxB3kLmA.js';
    const SSR_BUILD_MAP = '.nuxt/dist/server/_nuxt/index-B2kR7mXp.mjs.map';

    let rootDir: string;
    let cwdSpy: MockInstance<typeof process.cwd>;

    beforeEach(() => {
      rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-nuxt-root-'));
      // The fallback deletion patterns are relative to the working directory.
      cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(rootDir);
      for (const file of [PUBLIC_MAP, PUBLIC_CHUNK, SSR_BUILD_MAP]) {
        fs.mkdirSync(path.dirname(path.join(rootDir, file)), { recursive: true });
        fs.writeFileSync(path.join(rootDir, file), '');
      }
    });

    afterEach(() => {
      cwdSpy.mockRestore();
      fs.rmSync(rootDir, { recursive: true, force: true });
    });

    function findDeletionPlugin(nitro: ReturnType<typeof createMockNitro>) {
      return [nitro.options.rollupConfig.plugins]
        .flat(2)
        .find(
          (plugin): plugin is { name: string; buildStart: () => Promise<void> } =>
            typeof plugin === 'object' &&
            plugin !== null &&
            'name' in plugin &&
            plugin.name === 'sentry-nuxt-public-source-map-deletion' &&
            'buildStart' in plugin &&
            typeof plugin.buildStart === 'function',
        );
    }

    function remainingFiles(): string[] {
      return [PUBLIC_MAP, PUBLIC_CHUNK, SSR_BUILD_MAP].filter(file => fs.existsSync(path.join(rootDir, file)));
    }

    it('deletes the source maps in the Nitro public dir when Nitro starts to bundle the server', async () => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: 'hidden', server: true } });
      const nitro = createMockNitro();
      const filesToDeleteAfterUpload = [`${rootDir.split(path.sep).join('/')}/.output/public/**/*.map`];

      setupSourceMaps({ sourcemaps: { filesToDeleteAfterUpload } }, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('nitro:init', nitro);
      const deletionPlugin = findDeletionPlugin(nitro);
      await deletionPlugin?.buildStart();

      expect(deletionPlugin).toBeDefined();
      expect(remainingFiles()).toEqual([PUBLIC_CHUNK, SSR_BUILD_MAP]);
    });

    // The Vite plugin never writes the client maps Sentry enabled, and Nitro still needs the SSR build maps.
    it('deletes nothing with the fallback patterns', async () => {
      const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: undefined } });
      const nitro = createMockNitro();

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('nitro:init', nitro);
      await findDeletionPlugin(nitro)?.buildStart();

      expect(remainingFiles()).toEqual([PUBLIC_MAP, PUBLIC_CHUNK, SSR_BUILD_MAP]);
    });

    // No Vite plugin runs with webpack or rspack, so the client maps Sentry enabled reach the public dir.
    it('deletes the client source maps Sentry enabled with a builder other than Vite', async () => {
      const mockNuxt = createMockNuxt({
        sourcemap: { client: undefined, server: undefined },
        builder: '@nuxt/webpack-builder',
      });
      const nitro = createMockNitro();

      setupSourceMaps({}, mockNuxt as unknown as Nuxt, vi.fn());
      await mockNuxt.triggerHook('modules:done');
      await mockNuxt.triggerHook('nitro:init', nitro);
      await findDeletionPlugin(nitro)?.buildStart();

      expect(remainingFiles()).toEqual([PUBLIC_CHUNK, SSR_BUILD_MAP]);
    });

    it.each([
      { label: 'prepare mode', nuxtOptions: { _prepare: true }, nitroOptions: {} },
      { label: 'dev mode', nuxtOptions: { dev: true }, nitroOptions: { dev: true } },
    ])('does not add the deletion plugin in $label', async ({ nuxtOptions, nitroOptions }) => {
      const mockNuxt = createMockNuxt(nuxtOptions);
      const nitro = createMockNitro(nitroOptions);

      setupSourceMaps(
        { sourcemaps: { filesToDeleteAfterUpload: ['.output/**/*.map'] } },
        mockNuxt as unknown as Nuxt,
        vi.fn(),
      );
      await mockNuxt.triggerHook('nitro:init', nitro);

      expect(findDeletionPlugin(nitro)).toBeUndefined();
    });
  });

  describe('debug logging', () => {
    it.each(['@nuxt/vite-builder', '@nuxt/webpack-builder'])(
      'names the option that keeps the source maps Sentry enabled with %s',
      async builder => {
        const mockNuxt = createMockNuxt({ sourcemap: { client: undefined, server: undefined }, builder });

        setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, vi.fn());
        await mockNuxt.triggerHook('modules:done');

        for (const side of ['client', 'server']) {
          expect(consoleLogSpy).toHaveBeenCalledWith(
            `[Sentry] We enabled \`'hidden'\` source maps for your ${side}-side build. Sentry deletes them after the upload. Set \`sourcemaps.delete: false\` to keep them.`,
          );
        }
      },
    );

    it('logs a [Sentry] message in production mode', async () => {
      const mockNuxt = createMockNuxt({ _prepare: false, dev: false });
      const { mockAddVitePlugin, getValidationPlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      const plugin = getValidationPlugin();
      if (plugin && typeof plugin.config === 'function') {
        (plugin.config as (config: UserConfig, env: ConfigEnv) => void)(
          { build: { ssr: false }, plugins: [] } as UserConfig,
          { mode: 'production', command: 'build' },
        );
      }

      const nitroConfig = { rollupConfig: { plugins: [] as unknown[], output: {} }, dev: false };
      await mockNuxt.triggerHook('nitro:config', nitroConfig);

      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('[Sentry] Validating Vite config for the client runtime.'),
      );
      expect(consoleLogSpy).toHaveBeenCalledWith(
        expect.stringContaining('[Sentry] Adding Sentry Rollup plugin to the server runtime.'),
      );
    });

    it('does not log a [Sentry] messages in prepare mode', async () => {
      const mockNuxt = createMockNuxt({ _prepare: true });
      const { mockAddVitePlugin, getValidationPlugin } = createMockAddVitePlugin();

      setupSourceMaps({ debug: true }, mockNuxt as unknown as Nuxt, mockAddVitePlugin);
      await mockNuxt.triggerHook('modules:done');

      const plugin = getValidationPlugin();
      if (plugin && typeof plugin.config === 'function') {
        (plugin.config as (config: UserConfig, env: ConfigEnv) => void)({ build: {}, plugins: [] } as UserConfig, {
          mode: 'production',
          command: 'build',
        });
      }

      await mockNuxt.triggerHook('nitro:config', { rollupConfig: { plugins: [] }, dev: false });

      expect(consoleLogSpy).not.toHaveBeenCalledWith(expect.stringContaining('[Sentry]'));
    });
  });
});
