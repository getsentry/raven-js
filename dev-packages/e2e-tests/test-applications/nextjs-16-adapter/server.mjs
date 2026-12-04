import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { join } from 'node:path';

const RENDER_SERVER_PORT = 3032;

// Plays the platform: runs the proxy and the render in processes of their own, like functions of their own on
// Vercel, and forwards a request to the render once the proxy lets it continue. This process has no Sentry SDK, so
// only what the proxy hands over reaches the render.
const { appRoutes } = JSON.parse(readFileSync(join(process.cwd(), '.next', 'e2e-adapter-outputs.json'), 'utf8'));

const proxyRunner = fork(join(import.meta.dirname, 'proxy-runner.mjs'));
const renderServer = fork(join(import.meta.dirname, 'render-server.mjs'), [String(RENDER_SERVER_PORT)]);
process.on('exit', () => {
  proxyRunner.kill();
  renderServer.kill();
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit());
}

// Listening only once both children can take requests, as Playwright starts the tests once port 3030 is open.
const childrenReady = Promise.all(
  [proxyRunner, renderServer].map(child => new Promise(resolve => child.once('message', resolve))),
);

let nextId = 0;
const pendingProxyResponses = new Map();
proxyRunner.on('message', message => {
  if (message === 'ready') {
    return;
  }
  pendingProxyResponses.get(message.id)?.(message);
  pendingProxyResponses.delete(message.id);
});

function runProxy(method, url, headers) {
  const id = nextId++;
  return new Promise(resolve => {
    pendingProxyResponses.set(id, resolve);
    proxyRunner.send({ id, method, url, headers });
  });
}

const server = createServer(async (req, res) => {
  try {
    const proxyResponse = await runProxy(req.method, req.url, req.headers);
    const middlewareNext = proxyResponse.headers['x-middleware-next'] ?? '';
    const { pathname } = new URL(req.url, 'http://localhost');

    if (!middlewareNext || !appRoutes[pathname]) {
      res.writeHead(proxyResponse.status, { 'x-middleware-next': middlewareNext });
      res.end(proxyResponse.body);
      return;
    }

    const renderRequest = httpRequest(
      {
        port: RENDER_SERVER_PORT,
        path: req.url,
        method: req.method,
        headers: getRenderRequestHeaders(req.headers, proxyResponse.headers),
      },
      renderResponse => {
        res.writeHead(renderResponse.statusCode ?? 500, {
          'content-type': renderResponse.headers['content-type'] ?? '',
          'x-middleware-next': middlewareNext,
        });
        renderResponse.pipe(res);
      },
    );
    renderRequest.on('error', error => {
      console.error(error);
      res.writeHead(500);
      res.end();
    });
    renderRequest.end();
  } catch (error) {
    console.error(error);
    res.writeHead(500);
    res.end();
  }
});
childrenReady.then(() => server.listen(3030));

// Applies the request header overrides of the proxy to the request of the render, as the platform does:
// `x-middleware-override-headers` lists every header of the new request, with its value in `x-middleware-request-*`.
function getRenderRequestHeaders(incomingHeaders, proxyResponseHeaders) {
  const overrides = proxyResponseHeaders['x-middleware-override-headers'];
  if (!overrides) {
    return incomingHeaders;
  }
  const headers = {};
  for (const key of overrides.split(',').map(key => key.trim())) {
    const value = proxyResponseHeaders[`x-middleware-request-${key}`];
    if (value !== undefined) {
      headers[key] = value;
    }
  }
  return headers;
}
