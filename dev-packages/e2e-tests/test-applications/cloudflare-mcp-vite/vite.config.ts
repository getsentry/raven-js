import { cloudflare } from '@cloudflare/vite-plugin';
import { sentryCloudflareVitePlugin } from '@sentry/cloudflare/vite';
import { defineConfig } from 'vite';

// The plugin wraps the worker entry and the `McpAgent`, and injects the `McpServer` constructor channel, so
// `src/index.ts` contains no Sentry calls.
export default defineConfig({
  plugins: [cloudflare(), sentryCloudflareVitePlugin()],
});
