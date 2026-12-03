import { mcpFeedbackIntegration } from '@sentry/mcp';

// Picked up by the Sentry vite plugin as the options for every wrapper it injects.
export default (env: Env) => ({
  dsn: env.E2E_TEST_DSN,
  environment: 'qa',
  tunnel: 'http://localhost:3031/',
  tracesSampleRate: 1.0,
  integrations: [mcpFeedbackIntegration()],
  transportOptions: {
    bufferSize: 1000,
  },
});
