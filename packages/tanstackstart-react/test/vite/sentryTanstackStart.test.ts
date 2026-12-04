import type { Plugin } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTransformPlugin } from '../../src/vite/autoInstrumentMiddleware';
import { sentryTanstackStart, type SentryTanstackStartOptions } from '../../src/vite/sentryTanstackStart';
import { makeServerInstrumentationPlugin } from '../../src/vite/serverInstrumentation';
import { makeAddSentryVitePlugin } from '../../src/vite/sourceMaps';
import { makeServerEntryTunnelPlugin, makeTunnelRoutePlugin } from '../../src/vite/tunnelRoute';

const mockSentryVitePlugin: Plugin = {
  name: 'sentry-vite-debug-id-upload-plugin',
  writeBundle: vi.fn(),
};

const mockEnableSourceMapsPlugin: Plugin = {
  name: 'sentry-tanstackstart-react-source-maps',
  apply: 'build',
  enforce: 'post',
  config: vi.fn(),
};

const mockComposeNitroServiceSourceMapsPlugin: Plugin = {
  name: 'sentry-tanstackstart-nitro-service-source-maps',
  apply: 'build',
  load: vi.fn(),
};

const mockEnableNitroSourceMapsPlugin: Plugin = {
  name: 'sentry-tanstackstart-nitro-source-maps',
  apply: 'build',
};

const mockServerInstrumentationPlugin: Plugin = {
  name: 'sentry-tanstackstart-server-instrumentation',
  apply: 'build',
};

const mockMiddlewarePlugin: Plugin = {
  name: 'sentry-vite-transform',
  apply: 'build',
  transform: vi.fn(),
};

const mockTunnelRoutePlugin: Plugin = {
  name: 'sentry-tanstackstart-tunnel-route',
  enforce: 'pre',
  transform: vi.fn(),
};

const mockServerEntryTunnelPlugin: Plugin = {
  name: 'sentry-tanstackstart-server-entry-tunnel',
  enforce: 'pre',
  load: vi.fn(),
};

const mockTunnelBasePathPlugin: Plugin = {
  name: 'sentry-tanstackstart-tunnel-base-path',
};

const mockRoutePatternPlugin: Plugin = {
  name: 'sentry-tanstackstart-route-patterns',
  enforce: 'pre',
  config: vi.fn(),
};

// Stub the orchestrion plugin so these stay pure wiring tests (no apm code transformer pulled in).
// Mirror the real plugin's contract: `buildTimeInstrumentation: false` yields the inert variant.
const orchestrionVite = vi.fn((options?: { buildTimeInstrumentation?: boolean }) => ({
  name: options?.buildTimeInstrumentation === false ? 'sentry-orchestrion-disabled' : 'sentry-orchestrion-vite',
}));
vi.mock('@sentry/server-utils/orchestrion/vite', () => ({
  sentryOrchestrionPlugin: (options?: { buildTimeInstrumentation?: boolean }) => orchestrionVite(options),
}));

const mockOrchestrionPlugin: Plugin = { name: 'sentry-orchestrion-vite' };

vi.mock('../../src/vite/routePatterns', () => ({
  makeRoutePatternPlugin: vi.fn(() => mockRoutePatternPlugin),
}));

vi.mock('../../src/vite/sourceMaps', () => ({
  createSourceMapState: vi.fn(() => ({ sdkEnabledSourceMaps: false, sdkEnabledNitroSourceMaps: false })),
  makeAddSentryVitePlugin: vi.fn(() => [mockSentryVitePlugin]),
  makeEnableSourceMapsVitePlugin: vi.fn(() => [mockEnableSourceMapsPlugin]),
}));

vi.mock('../../src/vite/nitroSourceMaps', () => ({
  makeComposeNitroServiceSourceMapsPlugin: vi.fn(() => mockComposeNitroServiceSourceMapsPlugin),
  makeEnableNitroSourceMapsPlugin: vi.fn(() => mockEnableNitroSourceMapsPlugin),
}));

vi.mock('../../src/vite/serverInstrumentation', () => ({
  makeServerInstrumentationPlugin: vi.fn(() => mockServerInstrumentationPlugin),
}));

vi.mock('../../src/vite/autoInstrumentMiddleware', () => ({
  makeTransformPlugin: vi.fn((options: SentryTanstackStartOptions) =>
    options.autoInstrumentMiddleware === false ? undefined : mockMiddlewarePlugin,
  ),
}));

const getRuntimeRelease = vi.fn<(options: SentryTanstackStartOptions) => string | undefined>(() => undefined);
vi.mock('../../src/vite/release', () => ({
  getRuntimeRelease: (options: SentryTanstackStartOptions) => getRuntimeRelease(options),
}));

vi.mock('../../src/vite/tunnelRoute', () => ({
  makeTunnelRoutePlugin: vi.fn(() => mockTunnelRoutePlugin),
  makeServerEntryTunnelPlugin: vi.fn(() => mockServerEntryTunnelPlugin),
  makeTunnelBasePathPlugin: vi.fn(() => ({ plugin: mockTunnelBasePathPlugin, getBasePath: () => '' })),
}));

describe('sentryTanstackStart()', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NODE_ENV = 'production';
  });

  afterEach(() => {
    process.env.NODE_ENV = 'production';
  });

  describe('source maps', () => {
    it('returns source maps plugins in production mode', () => {
      const plugins = sentryTanstackStart({ autoInstrumentMiddleware: false });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockEnableSourceMapsPlugin,
        mockEnableNitroSourceMapsPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
      ]);
    });

    it('returns no build-time plugins in development mode when tunnelRoute is not configured', () => {
      process.env.NODE_ENV = 'development';

      const plugins = sentryTanstackStart({ autoInstrumentMiddleware: false });

      expect(plugins).toEqual([mockRoutePatternPlugin, mockTunnelBasePathPlugin, mockServerEntryTunnelPlugin]);
    });

    it('returns only the tunnel route plugin in development mode when tunnelRoute is configured', () => {
      process.env.NODE_ENV = 'development';

      const plugins = sentryTanstackStart({
        autoInstrumentMiddleware: false,
        tunnelRoute: { allowedDsns: ['https://public@o0.ingest.sentry.io/0'] },
      });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockTunnelRoutePlugin,
      ]);
    });

    it('returns Sentry Vite plugins but not enable source maps plugin when sourcemaps.disable is true', () => {
      const plugins = sentryTanstackStart({
        autoInstrumentMiddleware: false,
        sourcemaps: { disable: true },
      });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
      ]);
    });

    it('returns Sentry Vite plugins but not enable source maps plugin when sourcemaps.disable is "disable-upload"', () => {
      const plugins = sentryTanstackStart({
        autoInstrumentMiddleware: false,
        sourcemaps: { disable: 'disable-upload' },
      });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
      ]);
    });

    it.each([{ upload: false }, { injectDebugIds: false }, { injectDebugIds: false, delete: false }])(
      'returns no enable source maps plugin with sourcemaps %j',
      sourcemaps => {
        const plugins = sentryTanstackStart({ autoInstrumentMiddleware: false, sourcemaps });

        expect(plugins).not.toContain(mockEnableSourceMapsPlugin);
        expect(plugins).not.toContain(mockEnableNitroSourceMapsPlugin);
        expect(plugins).toContain(mockSentryVitePlugin);
      },
    );

    it.each([{ upload: false, delete: false }, { delete: true }, { disable: true, upload: true }])(
      'returns the enable source maps plugins with sourcemaps %j',
      sourcemaps => {
        const plugins = sentryTanstackStart({ autoInstrumentMiddleware: false, sourcemaps });

        expect(plugins).toContain(mockEnableSourceMapsPlugin);
        expect(plugins).toContain(mockEnableNitroSourceMapsPlugin);
      },
    );

    it('returns Sentry Vite plugins and enable source maps plugin when sourcemaps.disable is false', () => {
      const plugins = sentryTanstackStart({
        autoInstrumentMiddleware: false,
        sourcemaps: { disable: false },
      });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockEnableSourceMapsPlugin,
        mockEnableNitroSourceMapsPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
      ]);
    });
  });

  describe('middleware auto-instrumentation', () => {
    it('includes middleware plugin by default', () => {
      const plugins = sentryTanstackStart({ sourcemaps: { disable: true } });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
        mockMiddlewarePlugin,
      ]);
    });

    it('includes middleware plugin when autoInstrumentMiddleware is true', () => {
      const plugins = sentryTanstackStart({
        autoInstrumentMiddleware: true,
        sourcemaps: { disable: true },
      });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
        mockMiddlewarePlugin,
      ]);
    });

    it('does not include middleware plugin when autoInstrumentMiddleware is false', () => {
      const plugins = sentryTanstackStart({
        autoInstrumentMiddleware: false,
        sourcemaps: { disable: true },
      });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
      ]);
    });

    it('includes the transform plugin in development mode', () => {
      process.env.NODE_ENV = 'development';

      expect(sentryTanstackStart()).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockMiddlewarePlugin,
      ]);
    });

    it('passes the options to makeTransformPlugin', () => {
      const options = { debug: true, reactComponentAnnotation: { enabled: true }, sourcemaps: { disable: true } };
      sentryTanstackStart(options);

      expect(makeTransformPlugin).toHaveBeenCalledWith(options);
    });
  });

  describe('release', () => {
    it('hands the release to the server entry and keeps the bundler plugin from injecting it', () => {
      getRuntimeRelease.mockReturnValueOnce('my-app@1.2.3');
      const options: SentryTanstackStartOptions = { release: { create: false }, sourcemaps: { disable: true } };

      sentryTanstackStart(options);

      expect(getRuntimeRelease).toHaveBeenCalledWith(options);
      expect(makeServerEntryTunnelPlugin).toHaveBeenCalledWith(undefined, expect.any(Function), 'my-app@1.2.3');
      expect(makeServerInstrumentationPlugin).toHaveBeenCalledWith({ debug: undefined, release: 'my-app@1.2.3' });
      expect(makeAddSentryVitePlugin).toHaveBeenCalledWith(
        {
          release: { create: false, name: 'my-app@1.2.3', inject: false },
          sourcemaps: { disable: true },
        },
        expect.any(Object),
      );
    });

    it('passes the options to the bundler plugin as they are without a release to hand over', () => {
      const options: SentryTanstackStartOptions = { release: { name: 'my-app@1.2.3', inject: false } };

      sentryTanstackStart(options);

      expect(makeServerEntryTunnelPlugin).toHaveBeenCalledWith(undefined, expect.any(Function), undefined);
      expect(makeAddSentryVitePlugin).toHaveBeenCalledWith(options, expect.any(Object));
    });

    it('resolves no release in development mode', () => {
      process.env.NODE_ENV = 'development';

      sentryTanstackStart({ release: { name: 'my-app@1.2.3' } });

      expect(getRuntimeRelease).not.toHaveBeenCalled();
      expect(makeServerEntryTunnelPlugin).toHaveBeenCalledWith(undefined, expect.any(Function), undefined);
    });
  });

  describe('managed tunnel route', () => {
    it('includes the managed tunnel route plugin in production when configured', () => {
      const plugins = sentryTanstackStart({
        tunnelRoute: {
          allowedDsns: ['https://public@o0.ingest.sentry.io/0'],
          path: '/monitor',
        },
        sourcemaps: { disable: true },
      });

      expect(plugins).toEqual([
        mockRoutePatternPlugin,
        mockTunnelBasePathPlugin,
        mockServerEntryTunnelPlugin,
        mockTunnelRoutePlugin,
        mockServerInstrumentationPlugin,
        mockOrchestrionPlugin,
        mockSentryVitePlugin,
        mockComposeNitroServiceSourceMapsPlugin,
        mockMiddlewarePlugin,
      ]);
    });

    it('passes tunnelRoute options through to the tunnel route plugin', () => {
      const options: SentryTanstackStartOptions = {
        tunnelRoute: {
          allowedDsns: ['https://public@o0.ingest.sentry.io/0'],
          path: '/monitor' as const,
        },
        sourcemaps: { disable: true },
      };

      sentryTanstackStart(options);

      expect(makeTunnelRoutePlugin).toHaveBeenCalledWith(options.tunnelRoute, undefined);
      expect(makeServerEntryTunnelPlugin).toHaveBeenCalledWith(options.tunnelRoute, expect.any(Function), undefined);
    });

    it('warns once that `tunnelRoute` is deprecated', async () => {
      // The warning is shown once per process, so this needs a module that hasn't warned yet.
      vi.resetModules();
      const { sentryTanstackStart: freshSentryTanstackStart } = await import('../../src/vite/sentryTanstackStart');
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      freshSentryTanstackStart({ sourcemaps: { upload: false, injectDebugIds: false } });
      expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('`tunnelRoute` option is deprecated'));

      freshSentryTanstackStart({ tunnelRoute: true, sourcemaps: { upload: false, injectDebugIds: false } });
      freshSentryTanstackStart({ tunnelRoute: '/monitor', sourcemaps: { upload: false, injectDebugIds: false } });

      expect(warnSpy).toHaveBeenCalledOnce();
      expect(warnSpy).toHaveBeenCalledWith(
        '[@sentry/tanstackstart-react] The `tunnelRoute` option is deprecated. Set `tunnel: true` in the browser `Sentry.init` and add `serveTunnelIntegration()` to the server `Sentry.init` instead.',
      );
      warnSpy.mockRestore();
    });
  });

  describe('server instrumentation', () => {
    it('passes debug through to the server instrumentation plugin', () => {
      sentryTanstackStart({ debug: true, sourcemaps: { disable: true } });

      expect(makeServerInstrumentationPlugin).toHaveBeenCalledWith({ debug: true });
    });

    it('does not add the server instrumentation plugin in development mode', () => {
      process.env.NODE_ENV = 'development';

      sentryTanstackStart({ sourcemaps: { disable: true } });

      expect(makeServerInstrumentationPlugin).not.toHaveBeenCalled();
    });
  });

  describe('orchestrion build-time instrumentation', () => {
    it('adds the orchestrion plugin by default', () => {
      const plugins = sentryTanstackStart({ sourcemaps: { disable: true } });

      expect(orchestrionVite).toHaveBeenCalledWith({ buildTimeInstrumentation: undefined });
      expect(plugins.map(plugin => plugin.name)).toContain('sentry-orchestrion-vite');
    });

    it('does not add the orchestrion plugin in development mode', () => {
      process.env.NODE_ENV = 'development';

      const plugins = sentryTanstackStart({ sourcemaps: { disable: true } });

      // Orchestrion force-bundles the instrumented (CommonJS) deps via `ssr.noExternal`, which the
      // `vite dev` SSR module runner can't evaluate — so it's a production-only transform.
      expect(orchestrionVite).not.toHaveBeenCalled();
      expect(plugins.map(plugin => plugin.name)).not.toContain('sentry-orchestrion-vite');
    });

    it('adds an inert orchestrion plugin when `buildTimeInstrumentation` is `false`', () => {
      const plugins = sentryTanstackStart({ buildTimeInstrumentation: false, sourcemaps: { disable: true } });
      const pluginNames = plugins.map(plugin => plugin.name);

      expect(orchestrionVite).toHaveBeenCalledWith({ buildTimeInstrumentation: false });
      expect(pluginNames).toContain('sentry-orchestrion-disabled');
      expect(pluginNames).not.toContain('sentry-orchestrion-vite');
    });
  });
});
