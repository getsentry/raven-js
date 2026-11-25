import * as fs from 'fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getBuildPluginOptions } from '../../src/config/getBuildPluginOptions';
import type { SentryBuildOptions } from '../../src/config/types';

vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, existsSync: vi.fn(actual.existsSync) };
});

describe('getBuildPluginOptions', () => {
  const mockReleaseName = 'test-release-1.0.0';
  const mockDistDirAbsPath = '/path/to/.next';

  function mockExistingDirectories(existingDirectories: string[]): void {
    vi.mocked(fs.existsSync).mockImplementation(p => existingDirectories.includes(String(p)));
  }

  afterEach(() => {
    vi.mocked(fs.existsSync).mockReset();
  });

  describe('basic functionality', () => {
    it('returns correct build plugin options with minimal configuration for after-production-compile-webpack', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        authToken: 'test-token',
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-webpack',
      });

      expect(result).toMatchObject({
        authToken: 'test-token',
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          assets: ['/path/to/.next/server', '/path/to/.next/static/chunks/pages', '/path/to/.next/static/chunks/app'],
          ignore: [
            '/path/to/.next/static/chunks/main-*',
            '/path/to/.next/static/chunks/framework-*',
            '/path/to/.next/static/chunks/framework.*',
            '/path/to/.next/static/chunks/polyfills-*',
            '/path/to/.next/static/chunks/webpack-*',
            '**/page_client-reference-manifest.js',
            '**/server-reference-manifest.js',
            '**/next-font-manifest.js',
            '**/middleware-build-manifest.js',
            '**/interception-route-rewrite-manifest.js',
            '**/route_client-reference-manifest.js',
            '**/middleware-react-loadable-manifest.js',
          ],
          sdkFilesToDeleteAfterUpload: undefined,
          rewriteSources: expect.any(Function),
        },
        release: {
          inject: false,
          name: mockReleaseName,
          create: undefined,
          finalize: undefined,
        },
        _metaOptions: {
          loggerPrefixOverride: '[@sentry/nextjs - After Production Compile (Webpack)]',
          telemetry: {
            metaFramework: 'nextjs',
          },
        },
        bundleSizeOptimizations: {},
        reactComponentAnnotation: undefined, // Should be undefined for after-production-compile
      });
    });

    it('forwards applicationKey to plugin options', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        applicationKey: 'my-app-key',
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-webpack',
      });

      expect(result.applicationKey).toBe('my-app-key');
    });

    it.each(['webpack-nodejs', 'webpack-edge'] as const)('does not forward applicationKey for %s builds', buildTool => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: { applicationKey: 'my-app-key' },
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool,
      });

      expect(result.applicationKey).toBeUndefined();
    });

    it('normalizes Windows paths to posix for glob patterns in after-production-compile builds', () => {
      const windowsPath = 'C:\\Users\\test\\.next';
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: windowsPath,
        buildTool: 'after-production-compile-webpack',
      });

      expect(result.sourcemaps?.assets).toEqual([
        'C:/Users/test/.next/server',
        'C:/Users/test/.next/static/chunks/pages',
        'C:/Users/test/.next/static/chunks/app',
      ]);
    });

    it('normalizes Windows paths to posix for webpack builds', () => {
      const windowsPath = 'C:\\Users\\test\\.next';
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: windowsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.assets).toEqual([
        'C:/Users/test/.next/static/chunks/pages/**',
        'C:/Users/test/.next/static/chunks/app/**',
      ]);
    });
  });

  describe('build tool specific behavior', () => {
    const baseSentryOptions: SentryBuildOptions = {
      org: 'test-org',
      project: 'test-project',
    };

    it('configures webpack-client build correctly', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result._metaOptions?.loggerPrefixOverride).toBe('[@sentry/nextjs - Client]');
      expect(result.sourcemaps?.assets).toEqual([
        '/path/to/.next/static/chunks/pages/**',
        '/path/to/.next/static/chunks/app/**',
      ]);
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/main-*',
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
      ]);
      expect(result.reactComponentAnnotation).toBeDefined();
    });

    it('configures webpack-client build with widenClientFileUpload correctly', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: {
          ...baseSentryOptions,
          widenClientFileUpload: true,
        },
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.assets).toEqual(['/path/to/.next/static/chunks/**']);
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
      ]);
    });

    it('configures webpack-nodejs build correctly', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-nodejs',
      });

      expect(result._metaOptions?.loggerPrefixOverride).toBe('[@sentry/nextjs - Node.js]');
      expect(result.sourcemaps?.assets).toEqual(['/path/to/.next/server/**', '/path/to/.next/serverless/**']);
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/main-*',
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
      ]);
      expect(result.reactComponentAnnotation).toBeDefined();
    });

    it('configures webpack-edge build correctly', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-edge',
      });

      expect(result._metaOptions?.loggerPrefixOverride).toBe('[@sentry/nextjs - Edge]');
      expect(result.sourcemaps?.assets).toEqual(['/path/to/.next/server/**', '/path/to/.next/serverless/**']);
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/main-*',
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
      ]);
      expect(result.reactComponentAnnotation).toBeDefined();
    });

    it('configures after-production-compile-webpack build correctly', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-webpack',
      });

      expect(result._metaOptions?.loggerPrefixOverride).toBe('[@sentry/nextjs - After Production Compile (Webpack)]');
      expect(result.sourcemaps?.assets).toEqual([
        '/path/to/.next/server',
        '/path/to/.next/static/chunks/pages',
        '/path/to/.next/static/chunks/app',
      ]);
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/main-*',
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
      ]);
      expect(result.reactComponentAnnotation).toBeUndefined();
    });

    it('configures after-production-compile-turbopack build correctly', () => {
      mockExistingDirectories(['/path/to/.next/static/chunks']);

      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result._metaOptions?.loggerPrefixOverride).toBe('[@sentry/nextjs - After Production Compile (Turbopack)]');
      expect(result.sourcemaps?.assets).toEqual([
        '/path/to/.next/server',
        '/path/to/.next/static/chunks', // Turbopack uses broader pattern
      ]);
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/main-*',
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
      ]);
      expect(result.reactComponentAnnotation).toBeUndefined();
    });

    it('includes both chunk directories in after-production-compile-turbopack assets when both exist', () => {
      mockExistingDirectories(['/path/to/.next/static/chunks', '/path/to/.next/static/immutable/chunks']);

      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result.sourcemaps?.assets).toEqual([
        '/path/to/.next/server',
        '/path/to/.next/static/chunks',
        '/path/to/.next/static/immutable/chunks',
      ]);
    });

    it('does not include the immutable chunks directory in after-production-compile-turbopack assets when it does not exist', () => {
      mockExistingDirectories(['/path/to/.next/static/chunks']);

      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result.sourcemaps?.assets).toEqual(['/path/to/.next/server', '/path/to/.next/static/chunks']);
    });

    it('does not include the static chunks directory in after-production-compile-turbopack assets when only the immutable chunks directory exists', () => {
      mockExistingDirectories(['/path/to/.next/static/immutable/chunks']);

      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result.sourcemaps?.assets).toEqual(['/path/to/.next/server', '/path/to/.next/static/immutable/chunks']);
    });

    it('only includes the server directory in after-production-compile-turbopack assets when no chunk directory exists', () => {
      mockExistingDirectories([]);

      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result.sourcemaps?.assets).toEqual(['/path/to/.next/server']);
    });
  });

  describe('useRunAfterProductionCompileHook functionality', () => {
    const baseSentryOptions: SentryBuildOptions = {
      org: 'test-org',
      project: 'test-project',
    };

    // Next.js computes the Subresource Integrity hashes during the compile, so the debug IDs must be
    // in the files before the hook runs.
    it('injects debug IDs without uploading when useRunAfterProductionCompileHook is true for webpack builds', () => {
      const webpackBuildTools = ['webpack-client', 'webpack-nodejs', 'webpack-edge'] as const;

      webpackBuildTools.forEach(buildTool => {
        const result = getBuildPluginOptions({
          sentryBuildOptions: baseSentryOptions,
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool,
          useRunAfterProductionCompileHook: true,
        });

        expect(result.sourcemaps).toEqual(expect.objectContaining({ upload: false, injectDebugIds: true }));
        expect(result.sourcemaps?.disable).toBeUndefined();
      });
    });

    it('passes the source map features on unchanged when useRunAfterProductionCompileHook is true for after-production-compile builds', () => {
      const afterProductionCompileBuildTools = [
        'after-production-compile-webpack',
        'after-production-compile-turbopack',
      ] as const;

      afterProductionCompileBuildTools.forEach(buildTool => {
        const result = getBuildPluginOptions({
          sentryBuildOptions: baseSentryOptions,
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool,
          useRunAfterProductionCompileHook: true,
        });

        expect(result.sourcemaps).toMatchObject({ disable: undefined, upload: undefined, injectDebugIds: undefined });
      });
    });

    it('passes the source map features on unchanged when useRunAfterProductionCompileHook is false', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: baseSentryOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
        useRunAfterProductionCompileHook: false,
      });

      expect(result.sourcemaps).toMatchObject({ disable: undefined, upload: undefined, injectDebugIds: undefined });
    });
  });

  describe('sourcemap configuration', () => {
    it('configures file deletion when deleteSourcemapsAfterUpload is enabled for after-production-compile-webpack', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          deleteSourcemapsAfterUpload: true,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-webpack',
      });

      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual([
        '/path/to/.next/static/**/*.js.map',
        '/path/to/.next/static/**/*.mjs.map',
        '/path/to/.next/static/**/*.cjs.map',
        '/path/to/.next/static/**/*.css.map',
      ]);
    });

    it('configures file deletion when deleteSourcemapsAfterUpload is enabled for after-production-compile-turbopack', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          deleteSourcemapsAfterUpload: true,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual([
        '/path/to/.next/static/**/*.js.map',
        '/path/to/.next/static/**/*.mjs.map',
        '/path/to/.next/static/**/*.cjs.map',
        '/path/to/.next/static/**/*.css.map',
      ]);
    });

    it('has the webpack plugin delete the client source maps instead of a glob', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: {
          org: 'test-org',
          project: 'test-project',
          sourcemaps: { deleteSourcemapsAfterUpload: true },
        },
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
        useRunAfterProductionCompileHook: false,
      });

      expect(result.sourcemaps).toMatchObject({
        sdkFilesToDeleteAfterUpload: undefined,
        sdkDeleteSourceMaps: true,
      });
    });

    it.each([false, undefined])('has the webpack plugin keep the client source maps when the option is %s', option => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: {
          org: 'test-org',
          project: 'test-project',
          sourcemaps: { deleteSourcemapsAfterUpload: option },
        },
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps).toMatchObject({
        sdkFilesToDeleteAfterUpload: undefined,
        sdkDeleteSourceMaps: false,
      });
    });

    it('does not delete client source maps in the webpack plugin with useRunAfterProductionCompileHook', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: {
          org: 'test-org',
          project: 'test-project',
          sourcemaps: { deleteSourcemapsAfterUpload: true },
        },
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
        useRunAfterProductionCompileHook: true,
      });

      // The upload runs after the compile, and the after-production-compile options delete the maps.
      expect(result.sourcemaps).toMatchObject({
        sdkFilesToDeleteAfterUpload: undefined,
        sdkDeleteSourceMaps: false,
      });
    });

    it.each(['webpack-nodejs', 'webpack-edge'] as const)(
      'does not delete source maps of %s builds even when deleteSourcemapsAfterUpload is enabled',
      buildTool => {
        const result = getBuildPluginOptions({
          sentryBuildOptions: {
            org: 'test-org',
            project: 'test-project',
            sourcemaps: { deleteSourcemapsAfterUpload: true },
          },
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool,
        });

        expect(result.sourcemaps).toMatchObject({
          sdkFilesToDeleteAfterUpload: undefined,
          sdkDeleteSourceMaps: false,
        });
      },
    );

    it.each(['after-production-compile-webpack', 'after-production-compile-turbopack'] as const)(
      'leaves sdkDeleteSourceMaps unset for %s builds',
      buildTool => {
        const result = getBuildPluginOptions({
          sentryBuildOptions: {
            org: 'test-org',
            project: 'test-project',
            sourcemaps: { deleteSourcemapsAfterUpload: true },
          },
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool,
        });

        expect(result.sourcemaps?.deleteSourcemapsAfterUpload).toBeUndefined();
        expect(result.sourcemaps?.sdkDeleteSourceMaps).toBeUndefined();
      },
    );

    it.each([true, false])(
      'sets sdkDeleteSourceMaps to the client delete option (deleteSourcemapsAfterUpload: %s)',
      option => {
        const result = getBuildPluginOptions({
          sentryBuildOptions: {
            org: 'test-org',
            project: 'test-project',
            sourcemaps: { deleteSourcemapsAfterUpload: option },
          },
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool: 'webpack-client',
        });

        expect(result.sourcemaps).toMatchObject({ sdkDeleteSourceMaps: option });
        expect(result.sourcemaps?.deleteSourcemapsAfterUpload).toBeUndefined();
      },
    );

    it('uses custom filesToDeleteAfterUpload string when provided', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          filesToDeleteAfterUpload: '.next/static/**/*.map',
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual(['.next/static/**/*.map']);
      expect(result.sourcemaps?.sdkDeleteSourceMaps).toBe(false);
    });

    it('uses custom filesToDeleteAfterUpload array when provided', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          filesToDeleteAfterUpload: ['.next/static/**/*.map', '.next/server/**/*.map'],
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual([
        '.next/static/**/*.map',
        '.next/server/**/*.map',
      ]);
    });

    it('filesToDeleteAfterUpload overrides deleteSourcemapsAfterUpload default pattern', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          deleteSourcemapsAfterUpload: true,
          filesToDeleteAfterUpload: ['custom/**/*.map'],
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual(['custom/**/*.map']);
      expect(result.sourcemaps?.sdkDeleteSourceMaps).toBe(false);
    });

    it('filesToDeleteAfterUpload bypasses server build guard', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          filesToDeleteAfterUpload: ['.next/server/**/*.map'],
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-nodejs',
      });

      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual(['.next/server/**/*.map']);
    });

    it('uses custom sourcemap assets when provided', () => {
      const customAssets = ['custom/path/**', 'another/path/**'];
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          assets: customAssets,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.assets).toEqual(customAssets);
    });

    it('merges custom sourcemap ignore patterns with defaults', () => {
      const customIgnore = ['**/vendor/**', '**/node_modules/**'];
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          ignore: customIgnore,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      // Custom patterns should be appended to defaults, not replace them
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/main-*',
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
        '**/vendor/**',
        '**/node_modules/**',
      ]);
    });

    it('handles single string custom sourcemap ignore pattern', () => {
      const customIgnore = '**/vendor/**';
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          ignore: customIgnore,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      // Single string pattern should be appended to defaults
      expect(result.sourcemaps?.ignore).toEqual([
        '/path/to/.next/static/chunks/main-*',
        '/path/to/.next/static/chunks/framework-*',
        '/path/to/.next/static/chunks/framework.*',
        '/path/to/.next/static/chunks/polyfills-*',
        '/path/to/.next/static/chunks/webpack-*',
        '**/page_client-reference-manifest.js',
        '**/server-reference-manifest.js',
        '**/next-font-manifest.js',
        '**/middleware-build-manifest.js',
        '**/interception-route-rewrite-manifest.js',
        '**/route_client-reference-manifest.js',
        '**/middleware-react-loadable-manifest.js',
        '**/vendor/**',
      ]);
    });

    it.each([
      ['after-production-compile-turbopack', true, ['custom/**/*.map']],
      ['after-production-compile-webpack', true, ['custom/**/*.map']],
    ] as const)(
      'deletes the static source maps next to the user files for %s with `delete: true`',
      (buildTool, deleteOption, userFiles) => {
        const result = getBuildPluginOptions({
          sentryBuildOptions: { sourcemaps: { delete: deleteOption, filesToDeleteAfterUpload: [...userFiles] } },
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool,
        });

        expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual([
          '/path/to/.next/static/**/*.js.map',
          '/path/to/.next/static/**/*.mjs.map',
          '/path/to/.next/static/**/*.cjs.map',
          '/path/to/.next/static/**/*.css.map',
          ...userFiles,
        ]);
      },
    );

    it('deletes only the user files with `delete: false`', () => {
      const result = getBuildPluginOptions({
        sentryBuildOptions: {
          sourcemaps: { delete: false, deleteSourcemapsAfterUpload: true, filesToDeleteAfterUpload: 'custom/**/*.map' },
        },
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual(['custom/**/*.map']);
    });

    // The plugin would also remove the server source maps, which broke deployments on Vercel.
    it.each(['webpack-nodejs', 'webpack-edge'] as const)(
      'keeps the source maps of %s with `delete: true`',
      buildTool => {
        const result = getBuildPluginOptions({
          sentryBuildOptions: { sourcemaps: { delete: true } },
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool,
        });

        expect(result.sourcemaps).toMatchObject({ sdkDeleteSourceMaps: false });
        expect(result.sourcemaps).not.toHaveProperty('delete');
      },
    );

    it('disables sourcemaps when disable flag is set', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          disable: true,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.disable).toBe(true);
    });
  });

  describe('source rewriting functionality', () => {
    it('rewrites webpack sources correctly', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      const rewriteSources = result.sourcemaps?.rewriteSources;
      expect(rewriteSources).toBeDefined();

      if (rewriteSources) {
        // Test webpack://_N_E/ prefix removal
        expect(rewriteSources('webpack://_N_E/src/pages/index.js', {})).toBe('src/pages/index.js');

        // Test general webpack:// prefix removal
        expect(rewriteSources('webpack://project/src/components/Button.js', {})).toBe(
          'project/src/components/Button.js',
        );

        // Test no rewriting for normal paths
        expect(rewriteSources('src/utils/helpers.js', {})).toBe('src/utils/helpers.js');
        expect(rewriteSources('./components/Layout.tsx', {})).toBe('./components/Layout.tsx');
      }
    });

    it('allows user to override rewriteSources', () => {
      const customRewrite = (source: string) => source.replace(/^custom\//, '');
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          rewriteSources: customRewrite,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.sourcemaps?.rewriteSources).toBe(customRewrite);
    });
  });

  describe('release configuration', () => {
    it('configures release with injection disabled when release name is provided', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        release: {
          create: true,
          finalize: true,
          dist: 'production',
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.release).toMatchObject({
        inject: false,
        name: mockReleaseName,
        create: true,
        finalize: true,
        dist: 'production',
      });
    });

    it('configures release as disabled when no release name is provided', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: undefined,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.release).toMatchObject({
        inject: false,
        create: false,
        finalize: false,
      });
    });

    it('passes release options through to the plugin', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        release: {
          create: true,
          vcsRemote: 'origin',
          setCommits: {
            auto: true,
          },
          deploy: {
            env: 'production',
          },
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.release).toHaveProperty('setCommits.auto', true);
      expect(result.release).toHaveProperty('deploy.env', 'production');
      expect(result.release).toHaveProperty('vcsRemote', 'origin');
    });
  });

  describe('react component annotation', () => {
    it('forwards the top-level option to the webpack plugin', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        reactComponentAnnotation: {
          enabled: true,
          ignoredComponents: ['Header'],
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.reactComponentAnnotation).toEqual({
        enabled: true,
        ignoredComponents: ['Header'],
      });
    });

    it('lets the deprecated webpack-scoped option override the top-level one', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        reactComponentAnnotation: {
          enabled: true,
          ignoredComponents: ['TopLevel'],
        },
        webpack: {
          reactComponentAnnotation: {
            ignoredComponents: ['Scoped'],
          },
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      // Merged field-wise: `enabled` comes from the top level, `ignoredComponents` from the scoped option
      expect(result.reactComponentAnnotation).toEqual({
        enabled: true,
        ignoredComponents: ['Scoped'],
      });
    });

    it('passes react component annotation options through for webpack builds', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        webpack: {
          reactComponentAnnotation: {
            enabled: true,
            ignoredComponents: ['MyComponent'],
          },
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.reactComponentAnnotation).toHaveProperty('enabled', true);
      expect(result.reactComponentAnnotation).toHaveProperty('ignoredComponents', ['MyComponent']);
    });

    it('sets react component annotation to undefined for after-production-compile builds', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        webpack: {
          reactComponentAnnotation: {
            enabled: true,
          },
        },
      };

      const afterProductionCompileBuildTools = [
        'after-production-compile-webpack',
        'after-production-compile-turbopack',
      ] as const;

      afterProductionCompileBuildTools.forEach(buildTool => {
        const result = getBuildPluginOptions({
          sentryBuildOptions,
          releaseName: mockReleaseName,
          distDirAbsPath: mockDistDirAbsPath,
          buildTool,
        });

        expect(result.reactComponentAnnotation).toBeUndefined();
      });
    });
  });

  describe('other configuration options', () => {
    it('passes through all standard configuration options', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        authToken: 'test-token',
        headers: { 'Custom-Header': 'value' },
        telemetry: false,
        debug: true,
        errorHandler: vi.fn(),
        silent: true,
        sentryUrl: 'https://custom.sentry.io',
        bundleSizeOptimizations: {
          excludeDebugStatements: true,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result).toMatchObject({
        authToken: 'test-token',
        headers: { 'Custom-Header': 'value' },
        org: 'test-org',
        project: 'test-project',
        telemetry: false,
        debug: true,
        errorHandler: sentryBuildOptions.errorHandler,
        silent: true,
        url: 'https://custom.sentry.io',
        bundleSizeOptimizations: {
          excludeDebugStatements: true,
        },
      });
    });

    it('passes top-level applicationKey, moduleMetadata and sourcemaps through to the plugin', () => {
      const resolveSourceMap = (artifactPath: string): string => `${artifactPath}.map`;
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        applicationKey: 'test-app-key',
        moduleMetadata: { team: 'sdk' },
        sourcemaps: {
          disable: false,
          resolveSourceMap,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result).toMatchObject({
        applicationKey: 'test-app-key',
        moduleMetadata: { team: 'sdk' },
        sourcemaps: expect.objectContaining({
          disable: false,
          resolveSourceMap,
        }),
      });
    });
  });

  describe('edge cases', () => {
    it('handles undefined release name gracefully', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: undefined,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'webpack-client',
      });

      expect(result.release).toMatchObject({
        inject: false,
        create: false,
        finalize: false,
      });
    });

    it('handles empty sourcemaps configuration', () => {
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {},
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: mockDistDirAbsPath,
        buildTool: 'after-production-compile-webpack',
      });

      expect(result.sourcemaps).toMatchObject({
        disable: undefined,
        assets: ['/path/to/.next/server', '/path/to/.next/static/chunks/pages', '/path/to/.next/static/chunks/app'],
        ignore: [
          '/path/to/.next/static/chunks/main-*',
          '/path/to/.next/static/chunks/framework-*',
          '/path/to/.next/static/chunks/framework.*',
          '/path/to/.next/static/chunks/polyfills-*',
          '/path/to/.next/static/chunks/webpack-*',
          '**/page_client-reference-manifest.js',
          '**/server-reference-manifest.js',
          '**/next-font-manifest.js',
          '**/middleware-build-manifest.js',
          '**/interception-route-rewrite-manifest.js',
          '**/route_client-reference-manifest.js',
          '**/middleware-react-loadable-manifest.js',
        ],
        sdkFilesToDeleteAfterUpload: undefined,
        rewriteSources: expect.any(Function),
      });
    });

    it('handles complex nested path structures', () => {
      const complexPath = '/very/deep/nested/path/with/multiple/segments/.next';
      mockExistingDirectories([`${complexPath}/static/chunks`]);
      const sentryBuildOptions: SentryBuildOptions = {
        org: 'test-org',
        project: 'test-project',
        sourcemaps: {
          deleteSourcemapsAfterUpload: true,
        },
      };

      const result = getBuildPluginOptions({
        sentryBuildOptions,
        releaseName: mockReleaseName,
        distDirAbsPath: complexPath,
        buildTool: 'after-production-compile-turbopack',
      });

      expect(result.sourcemaps?.assets).toEqual([`${complexPath}/server`, `${complexPath}/static/chunks`]);
      expect(result.sourcemaps?.sdkFilesToDeleteAfterUpload).toEqual([
        `${complexPath}/static/**/*.js.map`,
        `${complexPath}/static/**/*.mjs.map`,
        `${complexPath}/static/**/*.cjs.map`,
        `${complexPath}/static/**/*.css.map`,
      ]);
    });
  });
});
