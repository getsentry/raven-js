import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

// Invokes the proxy entrypoint directly, without next-server, in a process of its own, like platforms that run the
// proxy separately from the render (e.g. Vercel). Without incoming trace context, Next.js >= 16.4.3 then starts a
// `Next.request` root span. `server.mjs` sends it each request over IPC.
const { middleware: middlewarePath, distDir } = JSON.parse(
  readFileSync(join(process.cwd(), '.next', 'e2e-adapter-outputs.json'), 'utf8'),
);
const { handler } = createRequire(import.meta.url)(middlewarePath);

process.on('message', async ({ id, method, url, headers }) => {
  try {
    const response = await handler(new Request(`http://localhost:3030${url}`, { method, headers }), {
      waitUntil: () => {},
      requestMeta: { relativeProjectDir: '.', distDir },
    });
    process.send({
      id,
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  } catch (error) {
    console.error(error);
    process.send({ id, status: 500, headers: {}, body: '' });
  }
});
process.send('ready');
