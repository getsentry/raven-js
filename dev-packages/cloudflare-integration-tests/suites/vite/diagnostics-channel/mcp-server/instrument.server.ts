import * as Sentry from '@sentry/cloudflare';
import { mcpFeedbackIntegration } from '@sentry/mcp';

interface Env {
  SENTRY_DSN: string;
}

export default Sentry.defineCloudflareOptions((env: Env) => ({
  dsn: env.SENTRY_DSN,
  tracesSampleRate: 1,
  integrations: [mcpFeedbackIntegration()],
}));
