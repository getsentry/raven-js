import { defineConfig } from 'vitest/config';
import baseConfig from '../../vite/vite.config';

export default defineConfig({
  ...baseConfig,
  test: {
    ...baseConfig.test,
    include: ['test/**/*.test.ts'],
    server: {
      deps: {
        // Inlined so its `vitest` import resolves to the Vitest that runs the tests, also on Node 20 (Vitest 4).
        inline: ['@effect/vitest'],
      },
    },
  },
});
