import { sentryVitePlugin } from '@sentry/bundler-plugins/vite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeCustomSentryVitePlugins } from '../../src/vite/makeCustomSentryVitePlugins';

vi.mock('@sentry/bundler-plugins/vite', () => ({
  sentryVitePlugin: vi.fn().mockReturnValue([{ name: 'sentry-vite-plugin' }]),
}));

describe('makeCustomSentryVitePlugins', () => {
  beforeEach(() => {
    // Without this, `toHaveBeenCalledWith` can match a call made by an earlier test,
    // so assertions pass against stale arguments instead of their own.
    vi.clearAllMocks();
  });

  // The release reaches the server build and the browser through `makeClientReleasePlugin`, so it stays out of the
  // content-hashed chunks.
  it('should pass release configuration to sentryVitePlugin with injection turned off', async () => {
    await makeCustomSentryVitePlugins({ release: { name: 'test-release', inject: true } });

    expect(sentryVitePlugin).toHaveBeenCalledTimes(1);
    expect(sentryVitePlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        release: {
          name: 'test-release',
          inject: false,
        },
      }),
    );
  });

  it('should pass applicationKey to sentryVitePlugin', async () => {
    await makeCustomSentryVitePlugins({
      applicationKey: 'my-app-key',
    });

    expect(sentryVitePlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        applicationKey: 'my-app-key',
      }),
    );
  });

  it('should return all plugins from sentryVitePlugin', async () => {
    const plugins = await makeCustomSentryVitePlugins({});
    expect(plugins).toHaveLength(1);
    expect(plugins?.[0]?.name).toBe('sentry-vite-plugin');
  });

  // React Router hashes the client files for Subresource Integrity before `sentryOnBuildEnd` runs,
  // so the plugin injects the debug IDs during the build.
  it('should inject debug IDs without uploading by default', async () => {
    await makeCustomSentryVitePlugins({});

    expect(sentryVitePlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcemaps: expect.objectContaining({
          upload: false,
          injectDebugIds: true,
        }),
      }),
    );
  });

  it.each([[{ injectDebugIds: false }], [{ disable: true }]])(
    'should not inject debug IDs when the user turns injection off (%j)',
    async sourcemaps => {
      await makeCustomSentryVitePlugins({ sourcemaps });

      expect(sentryVitePlugin).toHaveBeenCalledWith(
        expect.objectContaining({
          sourcemaps: expect.objectContaining({ injectDebugIds: false }),
        }),
      );
    },
  );

  // `makeEnableSourceMapsPlugin` turns the maps on and `sentryOnBuildEnd` uploads and deletes them.
  // The plugin must not turn maps on that the SDK left off, nor delete them before the upload.
  // No user option may change this.
  it('should never upload or manage the source maps in the plugin whatever the user configures', async () => {
    await makeCustomSentryVitePlugins({
      sourcemaps: {
        disable: false,
        upload: true,
        injectDebugIds: true,
        delete: true,
        assets: ['dist/**'],
        filesToDeleteAfterUpload: ['./build/**/*.map'],
      },
    });

    expect(sentryVitePlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcemaps: {
          upload: false,
          injectDebugIds: true,
          sdkDeleteSourceMaps: false,
          filesToDeleteAfterUpload: undefined,
        },
      }),
    );
  });

  // metaFramework identifies the SDK to Sentry telemetry, so it stays pinned.
  it('should always report react-router as the metaFramework', async () => {
    await makeCustomSentryVitePlugins({ org: 'my-org' });

    expect(sentryVitePlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        _metaOptions: {
          telemetry: {
            metaFramework: 'react-router',
          },
        },
      }),
    );
  });

  it('should pass reactComponentAnnotation through to sentryVitePlugin', async () => {
    await makeCustomSentryVitePlugins({
      reactComponentAnnotation: { enabled: true, ignoredComponents: ['MyComponent'] },
    });

    expect(sentryVitePlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        reactComponentAnnotation: { enabled: true, ignoredComponents: ['MyComponent'] },
      }),
    );
  });

  it('should pass moduleMetadata through to sentryVitePlugin', async () => {
    await makeCustomSentryVitePlugins({ moduleMetadata: { team: 'sdk' } });

    expect(sentryVitePlugin).toHaveBeenCalledWith(expect.objectContaining({ moduleMetadata: { team: 'sdk' } }));
  });

  // Release creation runs in the plugin's `writeBundle`, so these have to reach the plugin too.
  it('should pass self-hosted and logging options through to sentryVitePlugin', async () => {
    const errorHandler = (): void => undefined;

    await makeCustomSentryVitePlugins({
      sentryUrl: 'https://my.sentry.io',
      headers: { 'X-My-Header': 'foo' },
      silent: true,
      errorHandler,
    });

    expect(sentryVitePlugin).toHaveBeenCalledWith(
      expect.objectContaining({
        // `sentryUrl` is spelled `url` on the plugin
        url: 'https://my.sentry.io',
        headers: { 'X-My-Header': 'foo' },
        silent: true,
        errorHandler,
      }),
    );
  });

  it('should warn when the removed `unstable_sentryVitePluginOptions` is still set', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // @ts-expect-error - removed in v11, but JS configs get no type checking
    await makeCustomSentryVitePlugins({ unstable_sentryVitePluginOptions: { org: 'other-org' } });

    expect(consoleWarnSpy).toHaveBeenCalledWith(expect.stringContaining('unstable_sentryVitePluginOptions'));

    consoleWarnSpy.mockRestore();
  });

  // The Vite plugin gets none of the user's source map options, so it cannot warn itself.
  it('warns about conflicting source map options', async () => {
    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await makeCustomSentryVitePlugins({ sourcemaps: { delete: false, filesToDeleteAfterUpload: ['build/**/*.map'] } });

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringContaining('`sourcemaps.filesToDeleteAfterUpload` still deletes the files'),
    );

    consoleWarnSpy.mockRestore();
  });
});
