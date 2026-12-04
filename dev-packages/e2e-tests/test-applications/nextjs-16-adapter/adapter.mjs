import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Records the built proxy and route entrypoints so `server.mjs` and `render-server.mjs` can invoke them separately,
// like Vercel does.
/** @type {import('next').NextAdapter} */
const adapter = {
  name: 'sentry-e2e-adapter',
  async onBuildComplete({ outputs, distDir }) {
    const appRoutes = Object.fromEntries(
      outputs.appRoutes.filter(route => route.runtime === 'nodejs').map(route => [route.pathname, route.filePath]),
    );
    await writeFile(
      join(distDir, 'e2e-adapter-outputs.json'),
      JSON.stringify({ middleware: outputs.middleware?.filePath, appRoutes, distDir }),
    );
  },
};

export default adapter;
