const builtinModules = require('module').builtinModules;
const nodePrefixedBuiltinModules = builtinModules.map(m => `node:${m}`);

module.exports = [
  // Browser SDK (ESM)
  {
    name: '@sentry/browser',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser - with treeshaking flags',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
    modifyWebpackConfig: function (config) {
      const webpack = require('webpack');

      config.plugins.push(
        new webpack.DefinePlugin({
          __SENTRY_DEBUG__: false,
          __RRWEB_EXCLUDE_SHADOW_DOM__: true,
          __RRWEB_EXCLUDE_IFRAME__: true,
          __SENTRY_EXCLUDE_REPLAY_WORKER__: true,
        }),
      );

      config.optimization.minimize = true;

      return config;
    },
  },
  {
    name: '@sentry/browser - with treeshaking flags tracing without tracing',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
    modifyWebpackConfig: function (config) {
      const webpack = require('webpack');

      config.plugins.push(
        new webpack.DefinePlugin({
          __SENTRY_DEBUG__: false,
          __RRWEB_EXCLUDE_SHADOW_DOM__: true,
          __RRWEB_EXCLUDE_IFRAME__: true,
          __SENTRY_EXCLUDE_REPLAY_WORKER__: true,
          __SENTRY_TRACING__: false,
        }),
      );

      config.optimization.minimize = true;

      return config;
    },
  },
  {
    name: '@sentry/browser (incl. Tracing)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Tracing Core)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingCoreIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Tracing + Span Streaming)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingIntegration', 'spanStreamingIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Tracing, Profiling)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingIntegration', 'browserProfilingIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Tracing, Replay)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingIntegration', 'replayIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Tracing, Replay) - with treeshaking flags',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingIntegration', 'replayIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
    modifyWebpackConfig: function (config) {
      const webpack = require('webpack');

      config.plugins.push(
        new webpack.DefinePlugin({
          __SENTRY_DEBUG__: false,
          __RRWEB_EXCLUDE_SHADOW_DOM__: true,
          __RRWEB_EXCLUDE_IFRAME__: true,
          __SENTRY_EXCLUDE_REPLAY_WORKER__: true,
        }),
      );

      config.optimization.minimize = true;

      return config;
    },
  },
  {
    name: '@sentry/browser (incl. Tracing, Replay with Canvas)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingIntegration', 'replayIntegration', 'replayCanvasIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Tracing, Replay, Feedback)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'browserTracingIntegration', 'replayIntegration', 'feedbackIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Feedback)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'feedbackIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. sendFeedback)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'sendFeedback'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. FeedbackAsync)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'feedbackAsyncIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Metrics)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'metrics'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Logs)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'logger'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/browser (incl. Metrics & Logs)',
    path: 'packages/browser/build/npm/esm/prod/index.js',
    import: createImport('init', 'metrics', 'logger'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // React SDK (ESM)
  {
    name: '@sentry/react',
    path: 'packages/react/build/esm/index.js',
    import: createImport('init', 'ErrorBoundary'),
    ignore: ['react/jsx-runtime'],
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/react (incl. Tracing)',
    path: 'packages/react/build/esm/index.js',
    import: createImport('init', 'ErrorBoundary', 'reactRouterV6BrowserTracingIntegration'),
    ignore: ['react/jsx-runtime'],
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Vue SDK (ESM)
  {
    name: '@sentry/vue',
    path: 'packages/vue/build/esm/index.js',
    import: createImport('init'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/vue (incl. Tracing)',
    path: 'packages/vue/build/esm/index.js',
    import: createImport('init', 'browserTracingIntegration'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Svelte SDK (ESM)
  {
    name: '@sentry/svelte',
    path: 'packages/svelte/build/esm/index.js',
    import: createImport('init'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Effect SDK (ESM), measured with the parts of Effect it pulls in
  {
    name: '@sentry/effect (client)',
    path: 'packages/effect/build/esm/index.client.js',
    import: createImport('layer'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/effect (client, incl. Tracing)',
    path: 'packages/effect/build/esm/index.client.js',
    import: createImport('layer', 'layerTracer'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/effect (client, incl. Tracing, Logs, Metrics)',
    path: 'packages/effect/build/esm/index.client.js',
    import: createImport('layer', 'layerTracer', 'layerLogger', 'layerMetrics'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Remix 3 browser SDK (ESM)
  {
    // Every export, not a named import: Remix 3 has no bundler, so an app ships every byte of this
    // file. The budget is what keeps `src/v3/index.client.ts` a named list. One added
    // `export * from '@sentry/browser'` measures 134 KB here, and more on the wire, because a real app
    // has no bundler to shake it.
    name: '@sentry/remix (Remix 3 client bundle)',
    path: 'packages/remix/build/esm/v3/client-bundle.js',
    import: '*',
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Browser CDN bundles
  {
    name: 'CDN Bundle',
    path: createCDNPath('bundle.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing)',
    path: createCDNPath('bundle.tracing.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Logs, Metrics)',
    path: createCDNPath('bundle.logs.metrics.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Logs, Metrics)',
    path: createCDNPath('bundle.tracing.logs.metrics.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Replay, Logs, Metrics)',
    path: createCDNPath('bundle.replay.logs.metrics.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay)',
    path: createCDNPath('bundle.tracing.replay.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay, Logs, Metrics)',
    path: createCDNPath('bundle.tracing.replay.logs.metrics.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay, Feedback)',
    path: createCDNPath('bundle.tracing.replay.feedback.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay, Feedback, Logs, Metrics)',
    path: createCDNPath('bundle.tracing.replay.feedback.logs.metrics.min.js'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // browser CDN bundles (non-gzipped)
  {
    name: 'CDN Bundle - uncompressed',
    path: createCDNPath('bundle.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing) - uncompressed',
    path: createCDNPath('bundle.tracing.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Logs, Metrics) - uncompressed',
    path: createCDNPath('bundle.logs.metrics.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Logs, Metrics) - uncompressed',
    path: createCDNPath('bundle.tracing.logs.metrics.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Replay, Logs, Metrics) - uncompressed',
    path: createCDNPath('bundle.replay.logs.metrics.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay) - uncompressed',
    path: createCDNPath('bundle.tracing.replay.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay, Logs, Metrics) - uncompressed',
    path: createCDNPath('bundle.tracing.replay.logs.metrics.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay, Feedback) - uncompressed',
    path: createCDNPath('bundle.tracing.replay.feedback.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: 'CDN Bundle (incl. Tracing, Replay, Feedback, Logs, Metrics) - uncompressed',
    path: createCDNPath('bundle.tracing.replay.feedback.logs.metrics.min.js'),
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Next.js SDK (ESM)
  {
    name: '@sentry/nextjs (client)',
    path: 'packages/nextjs/build/esm/client/index.js',
    import: createImport('init'),
    ignore: ['next/router', 'next/constants'],
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // SvelteKit SDK (ESM)
  {
    name: '@sentry/sveltekit (client)',
    path: 'packages/sveltekit/build/esm/client/index.js',
    import: createImport('init'),
    ignore: ['$app/stores'],
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Astro SDK (ESM). Vite 8 bundles with rolldown, which before 1.3.4 kept the web vitals code with tracing excluded.
  {
    name: '@sentry/astro (client) - rolldown, without tracing',
    path: 'packages/astro/build/esm/index.client.js',
    import: createImport('init'),
    gzip: true,
    disablePlugins: ['@size-limit/webpack'],
    webpack: false,
    // size-limit has no rolldown plugin. esbuild gets the finished rolldown bundle and only passes it through, because
    // its own tree shaking would hide what rolldown failed to remove.
    modifyEsbuildConfig: function (config) {
      config.format = 'esm';
      config.treeShaking = false;
      config.minifyIdentifiers = false;
      config.minifySyntax = false;
      config.minifyWhitespace = false;
      config.plugins = [
        {
          name: 'rolldown',
          setup(build) {
            build.onLoad({ filter: /.*/ }, async ({ path }) => {
              const { rolldown } = await import('rolldown');
              const bundle = await rolldown({
                input: path,
                platform: 'browser',
                transform: { define: { __SENTRY_TRACING__: 'false' } },
              });
              const { output } = await bundle.generate({ format: 'esm', minify: true, codeSplitting: false });
              await bundle.close();
              return { contents: output[0].code, loader: 'js' };
            });
          },
        },
      ];
      return config;
    },
  },
  // Core SDK subpath entry points (ESM)
  {
    name: '@sentry/core/server',
    path: 'packages/core/build/esm/server.js',
    import: '*',
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/core/browser',
    path: 'packages/core/build/esm/browser.js',
    import: '*',
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Node SDK (ESM)
  {
    name: '@sentry/node',
    path: 'packages/node/build/esm/index.js',
    import: createImport('init'),
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  {
    name: '@sentry/node/import (ESM hook with diagnostics-channel injection)',
    path: ['packages/server-runtime-injection/build/esm/hook.js', 'packages/node/build/import-hook.mjs'],
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
    modifyWebpackConfig: function (config) {
      // Both packages declare `sideEffects: false`, which lets webpack
      // drop the side-effecting `--import` entry and report 0 bytes.
      // Keep side effects so this measures what Node really loads.
      config.optimization = { ...config.optimization, sideEffects: false };

      return config;
    },
  },
  {
    name: '@sentry/node - without tracing',
    path: 'packages/node/build/esm/index.js',
    import: createImport('initWithoutDefaultIntegrations', 'getDefaultIntegrationsWithoutPerformance'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    modifyWebpackConfig: function (config) {
      const webpack = require('webpack');

      config.plugins.push(
        new webpack.DefinePlugin({
          __SENTRY_TRACING__: false,
        }),
      );

      config.optimization.minimize = true;

      return config;
    },
  },
  {
    name: '@sentry/node - without channel injection',
    path: 'packages/node/build/esm/index.js',
    import: createImport('init'),
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    modifyWebpackConfig: function (config) {
      const webpack = require('webpack');
      config.plugins.push(
        new webpack.DefinePlugin({
          __SENTRY_CHANNEL_INJECTION__: false,
        }),
      );
      config.optimization.minimize = true;
      return config;
    },
  },
  // AWS SDK (ESM)
  {
    name: '@sentry/aws-serverless',
    path: 'packages/aws-serverless/build/npm/esm/index.js',
    import: createImport('init'),
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    gzip: true,
    disablePlugins: ['@size-limit/esbuild'],
  },
  // Cloudflare SDK (ESM) - compressed, minified to match `wrangler deploy --dry-run --minify` output
  {
    name: '@sentry/cloudflare (withSentry) - minified',
    path: 'packages/cloudflare/build/esm/prod/index.js',
    import: createImport('withSentry', 'instrumentDurableObjectWithSentry', 'instrumentWorkflowWithSentry'),
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/webpack'],
    webpack: false,
    modifyEsbuildConfig: function (config) {
      config.keepNames = true;
      // Match wrangler's build settings
      config.conditions = ['workerd', 'worker', 'browser'];
      config.platform = 'browser';
      config.format = 'esm';
      return config;
    },
  },
  // Cloudflare SDK (ESM) - uncompressed, unminified to match `wrangler deploy --dry-run` output
  {
    name: '@sentry/cloudflare (withSentry)',
    path: 'packages/cloudflare/build/esm/prod/index.js',
    import: createImport('withSentry', 'instrumentDurableObjectWithSentry', 'instrumentWorkflowWithSentry'),
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/webpack'],
    webpack: false,
    modifyEsbuildConfig: function (config) {
      config.minify = false;
      config.minifyIdentifiers = false;
      config.minifySyntax = false;
      config.minifyWhitespace = false;
      config.keepNames = true;
      // Match wrangler's build settings
      config.conditions = ['workerd', 'worker', 'browser'];
      config.platform = 'browser';
      config.format = 'esm';
      return config;
    },
  },
  // Cloudflare SDK with an instrumented CommonJS package (`express`, `mysql`). `sentryCloudflareVitePlugin` makes such a
  // package `require` the orchestrion `diagnostics_channel` facade, so the Worker gets the CommonJS build of the facade
  // next to the ES module build of the SDK. Everything that the facade loads at runtime is added to the bundle.
  {
    name: '@sentry/cloudflare (withSentry, instrumented CommonJS package) - minified',
    path: [
      'packages/cloudflare/build/esm/prod/index.js',
      'packages/cloudflare/build/cjs/prod/orchestrion-diagnostics-channel.js',
    ],
    import: {
      'packages/cloudflare/build/esm/prod/index.js': createImport(
        'withSentry',
        'instrumentDurableObjectWithSentry',
        'instrumentWorkflowWithSentry',
      ),
      'packages/cloudflare/build/cjs/prod/orchestrion-diagnostics-channel.js': createImport('tracingChannel'),
    },
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/webpack'],
    webpack: false,
    modifyEsbuildConfig: function (config) {
      config.keepNames = true;
      // Match wrangler's build settings
      config.conditions = ['workerd', 'worker', 'browser'];
      config.platform = 'browser';
      config.format = 'esm';
      return config;
    },
  },
  // Next.js on Cloudflare Workers (ESM) - minified to match `wrangler deploy --dry-run --minify` output. An import of
  // `@sentry/node` in this entry more than doubles its size.
  {
    name: '@sentry/nextjs/cloudflare (withSentry) - minified',
    path: 'packages/nextjs/build/esm/cloudflare/index.js',
    import: createImport('withSentry'),
    ignore: [...builtinModules, ...nodePrefixedBuiltinModules],
    gzip: false,
    brotli: false,
    disablePlugins: ['@size-limit/webpack'],
    webpack: false,
    modifyEsbuildConfig: function (config) {
      config.keepNames = true;
      // Match wrangler's build settings
      config.conditions = ['workerd', 'worker', 'browser'];
      config.platform = 'browser';
      config.format = 'esm';
      return config;
    },
  },
];

function createImport(...args) {
  return `{ ${args.join(', ')} }`;
}

function createCDNPath(name) {
  return `packages/browser/build/bundles/${name}`;
}
