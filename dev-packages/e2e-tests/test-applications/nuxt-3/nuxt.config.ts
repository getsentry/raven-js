// https://nuxt.com/docs/api/configuration/nuxt-config

// The SDK reads `vercel.json` only in a Vercel build.
process.env.VERCEL = '1';

export default defineNuxtConfig({
  modules: ['@sentry/nuxt/module'],
  sentry: {
    _experimental: {
      vercelCronsMonitoring: true,
    },
  },
  imports: {
    autoImport: false,
  },
  runtimeConfig: {
    public: {
      sentry: {
        dsn: 'https://public@dsn.ingest.sentry.io/1337',
      },
    },
  },
  nitro: {
    // `VERCEL` would otherwise select the Vercel preset.
    preset: 'node-server',
    experimental: {
      database: true,
    },
    database: {
      default: {
        connector: 'sqlite',
        options: { name: 'db' },
      },
      users: {
        connector: 'sqlite',
        options: { name: 'users_db' },
      },
      analytics: {
        connector: 'sqlite',
        options: { name: 'analytics_db' },
      },
    },
    storage: {
      'test-storage': {
        driver: 'memory',
      },
    },
  },
});
