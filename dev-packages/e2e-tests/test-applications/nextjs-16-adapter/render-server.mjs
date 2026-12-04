import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';

// Invokes the route entrypoints directly, without next-server, in a process of its own, like a function of its own on
// Vercel. `server.mjs` forwards a request here once the proxy lets it continue.
const { appRoutes, distDir } = JSON.parse(
  readFileSync(join(process.cwd(), '.next', 'e2e-adapter-outputs.json'), 'utf8'),
);
const require = createRequire(import.meta.url);

createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    const { handler } = require(appRoutes[pathname]);
    await handler(req, res, {
      waitUntil: () => {},
      requestMeta: { relativeProjectDir: '.', distDir },
    });
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end();
  }
}).listen(Number(process.argv[2]), () => process.send('ready'));
