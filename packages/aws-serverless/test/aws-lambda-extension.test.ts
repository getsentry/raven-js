import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AwsLambdaExtension, getSentryDSNFromEnv } from '../src/lambda-extension/aws-lambda-extension';

vi.mock('node:http', async () => {
  const original = await vi.importActual('node:http');
  return { ...original };
});

describe('AwsLambdaExtension.next', () => {
  let server: http.Server;
  let extension: AwsLambdaExtension;

  beforeEach(async () => {
    server = http.createServer();
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    vi.stubEnv('AWS_LAMBDA_RUNTIME_API', `127.0.0.1:${(server.address() as AddressInfo).port}`);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{}', { headers: { 'lambda-extension-identifier': 'test-extension-id' } }),
    );
    extension = new AwsLambdaExtension();
    await extension.register();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  test('uses timeout-free HTTP requests for successive events', async () => {
    vi.mocked(fetch).mockRejectedValue(new Error('fetch headers timeout'));
    const get = vi.spyOn(http, 'get');
    const requests: Array<{ method: string | undefined; url: string | undefined; extensionId: unknown }> = [];
    server.on('request', (req, res) => {
      requests.push({ method: req.method, url: req.url, extensionId: req.headers['lambda-extension-identifier'] });
      res.end(JSON.stringify({ eventType: 'INVOKE' }));
    });

    await expect(extension.next()).resolves.toBeUndefined();
    await expect(extension.next()).resolves.toBeUndefined();

    expect(get).toHaveBeenCalledWith(
      `http://${process.env.AWS_LAMBDA_RUNTIME_API}/2020-01-01/extension/event/next`,
      {
        agent: false,
        timeout: 0,
        headers: { 'Lambda-Extension-Identifier': 'test-extension-id', 'Content-Type': 'application/json' },
      },
      expect.any(Function),
    );
    expect(requests).toEqual([
      { method: 'GET', url: '/2020-01-01/extension/event/next', extensionId: 'test-extension-id' },
      { method: 'GET', url: '/2020-01-01/extension/event/next', extensionId: 'test-extension-id' },
    ]);
  });

  test.each([403, 500])('rejects a %i response with the error body', async status => {
    server.once('request', (_req, res) => {
      res.writeHead(status);
      res.end('Extension API error');
    });

    await expect(extension.next()).rejects.toThrow('Failed to advance to next event: Extension API error');
  });

  test('rejects when the connection closes before headers arrive', async () => {
    server.once('request', req => req.socket.destroy());

    await expect(extension.next()).rejects.toThrow('socket hang up');
  });

  test('rejects when the response body is interrupted', async () => {
    server.once('request', (_req, res) => {
      res.writeHead(200, { 'Content-Length': '100' });
      res.flushHeaders();
      res.end('{');
    });

    await expect(extension.next()).rejects.toThrow();
  });

  test('rejects before registration', async () => {
    await expect(new AwsLambdaExtension().next()).rejects.toThrow('Extension ID is not set');
  });
});

describe('AwsLambdaExtension.startSentryTunnel', () => {
  const servers: Array<http.Server> = [];

  async function listen(server: http.Server): Promise<number> {
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return (server.address() as AddressInfo).port;
  }

  async function setup(): Promise<{
    sendEnvelope: (options?: { gzip?: boolean; header?: Record<string, unknown> }) => Promise<void>;
    received: Promise<Received>;
    upstreamPort: number;
    proxyPort: number;
    connects: string[];
  }> {
    type Received = { url: string | undefined; body: string; encoding: string | undefined };
    let resolveReceived: (value: Received) => void;
    const received = new Promise<Received>(resolve => {
      resolveReceived = resolve;
    });
    const upstreamPort = await listen(
      http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
          const raw = Buffer.concat(chunks);
          const encoding = req.headers['content-encoding'];
          resolveReceived({ url: req.url, body: (encoding === 'gzip' ? gunzipSync(raw) : raw).toString(), encoding });
          res.end('{}');
        });
      }),
    );

    const connects: string[] = [];
    const proxy = http.createServer();
    proxy.on('connect', (req: http.IncomingMessage, clientSocket: net.Socket) => {
      connects.push(req.url ?? '');
      const [host, port] = (req.url ?? '').split(':');
      const upstreamSocket = net.connect(Number(port), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });
    });
    const proxyPort = await listen(proxy);

    const dsn = `http://public@127.0.0.1:${upstreamPort}/1`;
    vi.stubEnv('SENTRY_DSN', dsn);

    const tunnel = new AwsLambdaExtension().startSentryTunnel(0);
    servers.push(tunnel);
    await once(tunnel, 'listening');
    const tunnelPort = (tunnel.address() as AddressInfo).port;

    const sendEnvelope: Awaited<ReturnType<typeof setup>>['sendEnvelope'] = async ({ gzip, header } = {}) => {
      const envelope = `${JSON.stringify({ dsn, ...header })}\n${JSON.stringify({ type: 'event' })}\n{}`;
      const res = await fetch(`http://127.0.0.1:${tunnelPort}/envelope`, {
        method: 'POST',
        body: gzip ? new Uint8Array(gzipSync(envelope)) : envelope,
        headers: gzip ? { 'content-encoding': 'gzip' } : {},
      });
      expect(res.status).toBe(200);
    };

    return { sendEnvelope, received, upstreamPort, proxyPort, connects };
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(
      servers.splice(0).map(server => {
        server.closeAllConnections();
        return new Promise<void>(resolve => server.close(() => resolve()));
      }),
    );
  });

  test('forwards envelopes directly when no proxy is set', async () => {
    vi.stubEnv('http_proxy', '');
    const { sendEnvelope, received, connects } = await setup();

    await sendEnvelope();

    await expect(received).resolves.toEqual({
      url: expect.stringMatching(/^\/api\/1\/envelope\/\?sentry_version=7&sentry_key=public/),
      body: expect.stringContaining('"type":"event"'),
    });
    expect(connects).toEqual([]);
  });

  test.each([
    ['a short header', {}],
    // Random text compresses badly, so this header does not fit in the part the tunnel decompresses first.
    ['a header above 4 KB', { trace: { transaction: randomBytes(6000).toString('base64') } }],
  ])('forwards gzipped envelopes with %s', async (_name, header) => {
    vi.stubEnv('http_proxy', '');
    const { sendEnvelope, received } = await setup();

    await sendEnvelope({ gzip: true, header });

    await expect(received).resolves.toEqual(
      expect.objectContaining({ encoding: 'gzip', body: expect.stringContaining('"type":"event"') }),
    );
  });

  test('forwards envelopes through http_proxy', async () => {
    const { sendEnvelope, received, upstreamPort, proxyPort, connects } = await setup();
    vi.stubEnv('http_proxy', `http://127.0.0.1:${proxyPort}`);

    await sendEnvelope();

    await expect(received).resolves.toEqual({
      url: expect.stringMatching(/^\/api\/1\/envelope\//),
      body: expect.stringContaining('"type":"event"'),
    });
    expect(connects).toEqual([`127.0.0.1:${upstreamPort}`]);
  });

  test('skips the proxy for hosts in no_proxy', async () => {
    const { sendEnvelope, received, proxyPort, connects } = await setup();
    vi.stubEnv('http_proxy', `http://127.0.0.1:${proxyPort}`);
    vi.stubEnv('no_proxy', '127.0.0.1');

    await sendEnvelope();

    await expect(received).resolves.toEqual(expect.objectContaining({ url: expect.any(String) }));
    expect(connects).toEqual([]);
  });
});

describe('getSentryDSNFromEnv', () => {
  afterEach(() => {
    delete process.env.SENTRY_DSN;
    vi.restoreAllMocks();
  });

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  test('returns undefined when SENTRY_DSN is unset', () => {
    expect(getSentryDSNFromEnv()).toEqual(undefined);
  });

  test('returns canonical dsn string when SENTRY_DSN is valid', () => {
    process.env.SENTRY_DSN = 'https://public@o1.ingest.sentry.io/1';

    expect(getSentryDSNFromEnv()).toEqual({
      protocol: 'https',
      publicKey: 'public',
      host: 'o1.ingest.sentry.io',
      projectId: '1',
      pass: '',
      path: '',
      port: '',
    });
  });

  test('returns undefined when SENTRY_DSN is invalid', () => {
    process.env.SENTRY_DSN = 'not-a-dsn';

    expect(getSentryDSNFromEnv()).toEqual(undefined);
  });
});
