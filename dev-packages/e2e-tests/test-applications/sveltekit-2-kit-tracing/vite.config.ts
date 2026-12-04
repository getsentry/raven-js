import { sentrySvelteKit } from '@sentry/sveltekit/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// The SDK reads `vercel.json` only in a Vercel build.
process.env.VERCEL = '1';

export default defineConfig({
  plugins: [
    sentrySvelteKit({
      autoUploadSourceMaps: false,
      _experimental: {
        vercelCronsMonitoring: true,
      },
    }),
    sveltekit(),
  ],
});
