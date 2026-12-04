import type { EventEnvelopeHeaders, Span } from '@sentry/core';
import { SENTRY_SEGMENT_NAME_SOURCE, HTTP_RESPONSE_STATUS_CODE, HTTP_ROUTE } from '@sentry/conventions/attributes';
import { getCapturedScopesOnSpan, getRootSpan, getSpanDescendants, spanIsSampled, spanToJSON } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import { NodeClient, serveTunnelIntegration, setCurrentClient } from '@sentry/node';
import { resetTunnelDefaults } from '@sentry/core/server';
import { TUNNEL_BASE_PATH_GLOBAL } from '../../src/common/tunnel';
import type { Handle } from '../../src/server-common/handleTypes';
import { redirect } from '@sveltejs/kit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addSentryCodeToPage,
  FETCH_PROXY_SCRIPT,
  isFetchProxyRequired,
  sentryHandle,
} from '../../src/server-common/handle';
import { getDefaultNodeClientOptions } from '../utils';

const mockCaptureException = vi.spyOn(SentryCore, 'captureException').mockImplementation(() => 'xx');

function mockEvent(override: Record<string, unknown> = {}): Parameters<Handle>[0]['event'] {
  const event: Parameters<Handle>[0]['event'] = {
    cookies: {} as any,
    fetch: () => Promise.resolve({} as any),
    getClientAddress: () => '',
    locals: {},
    params: { id: '123' },
    platform: {},
    request: {
      method: 'GET',
      headers: {
        get: () => null,
        append: () => {},
        delete: () => {},
        forEach: () => {},
        has: () => false,
        set: () => {},
      },
    } as any,
    route: { id: '/users/[id]' },
    setHeaders: () => {},
    url: new URL('http://localhost:3000/users/123'),
    isDataRequest: false,

    ...override,
  };

  return event;
}

const mockResponse = { status: 200, headers: {}, body: '' } as any;

const enum Type {
  Sync = 'sync',
  Async = 'async',
}

function resolve(
  type: Type,
  isError: boolean,
  throwSpecialError?: 'redirect' | 'http',
): Parameters<Handle>[0]['resolve'] {
  if (throwSpecialError === 'redirect') {
    throw redirect(302, '/redirect');
  }
  if (throwSpecialError === 'http') {
    throw { status: 404, body: 'Not found' };
  }

  if (type === Type.Sync) {
    return (..._args: unknown[]) => {
      if (isError) {
        throw new Error(type);
      }

      return mockResponse;
    };
  }

  return (..._args: unknown[]) => {
    return new Promise((resolve, reject) => {
      if (isError) {
        reject(new Error(type));
      } else {
        resolve(mockResponse);
      }
    });
  };
}

let client: NodeClient;

beforeEach(() => {
  const options = getDefaultNodeClientOptions({ tracesSampleRate: 1.0 });
  client = new NodeClient(options);
  setCurrentClient(client);
  client.init();

  mockCaptureException.mockClear();
  vi.clearAllMocks();
});

describe('sentryHandle with span streaming', () => {
  let streamingClient: NodeClient;

  beforeEach(() => {
    streamingClient = new NodeClient(getDefaultNodeClientOptions({ tracesSampleRate: 1.0, traceLifecycle: 'stream' }));
    setCurrentClient(streamingClient);
    streamingClient.init();
  });

  async function rootSpanNameFor(event: Parameters<Handle>[0]['event']): Promise<string | undefined> {
    let rootSpan: Span | undefined;
    streamingClient.on('spanEnd', span => {
      if (span === getRootSpan(span)) {
        rootSpan = span;
      }
    });

    await sentryHandle({ handleUnknownRoutes: true })({ event, resolve: async () => mockResponse });

    return rootSpan && spanToJSON(rootSpan).name;
  }

  it('keeps the parameterized route as the span name', async () => {
    expect(await rootSpanNameFor(mockEvent())).toEqual('GET /users/[id]');
  });

  it('names a span without a resolved route after the request method', async () => {
    expect(await rootSpanNameFor(mockEvent({ route: { id: null } }))).toEqual('GET');
  });

  it("replaces SvelteKit's own root span name when no route resolves", async () => {
    const kitRootSpan = SentryCore.startInactiveSpan({ name: 'GET http://localhost:3000/users/123' });

    await sentryHandle({ handleUnknownRoutes: true })({
      event: mockEvent({ route: { id: null }, tracing: { enabled: true, root: kitRootSpan } }),
      resolve: async () => mockResponse,
    });

    expect(spanToJSON(kitRootSpan).name).toEqual('GET');
    kitRootSpan.end();
  });
});

describe('sentryHandle with the managed tunnel', () => {
  const DSN = 'https://public@o1.ingest.sentry.io/1337';

  function makeTunnelRequest(path: string): Request {
    const body = SentryCore.serializeEnvelope(SentryCore.createEnvelope({ dsn: DSN }, [])) as string;

    return new Request(`http://localhost:3000${path}`, {
      method: 'POST',
      body,
      headers: { 'content-length': String(body.length) },
    });
  }

  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('forwarded'))),
    );
    const client = new NodeClient(getDefaultNodeClientOptions({ dsn: DSN, integrations: [serveTunnelIntegration()] }));
    setCurrentClient(client);
    client.init();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetTunnelDefaults();
  });

  it('answers tunnel requests without resolving the route', async () => {
    const mockResolve = vi.fn();

    const response = await sentryHandle()({
      event: mockEvent({ request: makeTunnelRequest(SentryCore.getTunnelPath(DSN)!), route: { id: null } }),
      resolve: mockResolve,
    });

    expect(await response.text()).toBe('forwarded');
    expect(mockResolve).not.toHaveBeenCalled();
  });

  it('serves the tunnel under the base path `sentrySvelteKit()` set before the handle was created', async () => {
    vi.stubGlobal(TUNNEL_BASE_PATH_GLOBAL, '/app');
    const mockResolve = vi.fn(() => Promise.resolve(new Response('app')));
    const handle = sentryHandle();

    const underBasePath = await handle({
      event: mockEvent({ request: makeTunnelRequest(`/app${SentryCore.getTunnelPath(DSN)!}`), route: { id: null } }),
      resolve: mockResolve,
    });
    const atRoot = await handle({
      event: mockEvent({ request: makeTunnelRequest(SentryCore.getTunnelPath(DSN)!), route: { id: null } }),
      resolve: mockResolve,
    });

    expect(await underBasePath.text()).toBe('forwarded');
    expect(await atRoot.text()).toBe('app');
  });

  it('resolves every other request', async () => {
    const mockResolve = vi.fn(() => Promise.resolve(new Response('app')));

    const response = await sentryHandle()({ event: mockEvent(), resolve: mockResolve });

    expect(await response.text()).toBe('app');
  });
});

describe('sentryHandle', () => {
  describe.each([
    // isSync, isError, expectedResponse
    [Type.Sync, true, undefined],
    [Type.Sync, false, mockResponse],
    [Type.Async, true, undefined],
    [Type.Async, false, mockResponse],
  ])('%s resolve with error %s', (type, isError, mockResponse) => {
    it('returns a response', async () => {
      let response: any = undefined;
      try {
        response = await sentryHandle()({ event: mockEvent(), resolve: resolve(type, isError) });
      } catch (e) {
        expect(e).toBeInstanceOf(Error);
        expect(e.message).toEqual(type);
      }

      expect(response).toEqual(mockResponse);
    });

    it("starts a span if there's no active span", async () => {
      let _span: Span | undefined = undefined;
      client.on('spanEnd', span => {
        if (span === getRootSpan(span)) {
          _span = span;
        }
      });

      try {
        await sentryHandle()({ event: mockEvent(), resolve: resolve(type, isError) });
      } catch {
        //
      }

      expect(_span!).toBeDefined();

      expect(spanToJSON(_span!).name).toEqual('GET /users/[id]');
      expect(spanToJSON(_span!).attributes['sentry.op']).toEqual('http.server');
      expect(spanToJSON(_span!).status).toEqual(isError ? 'error' : 'ok');
      expect(spanToJSON(_span!).attributes?.[SENTRY_SEGMENT_NAME_SOURCE]).toEqual('route');
      expect(spanToJSON(_span!).attributes?.[HTTP_ROUTE]).toEqual('/users/[id]');

      expect(spanToJSON(_span!).end_timestamp).toBeDefined();

      const spans = getSpanDescendants(_span!);
      expect(spans).toHaveLength(1);
    });

    it("doesn't start a span if sveltekit tracing is enabled", async () => {
      const kitRootSpan = SentryCore.startInactiveSpan({ name: 'sveltekit.handle.root' });
      let _span: Span | undefined = undefined;
      client.on('spanEnd', span => {
        if (span === getRootSpan(span)) {
          _span = span;
        }
      });

      try {
        await sentryHandle()({
          event: mockEvent({ tracing: { enabled: true, root: kitRootSpan } }),
          resolve: resolve(type, isError),
        });
      } catch {
        //
      }

      expect(_span).toBeUndefined();
      expect(spanToJSON(kitRootSpan).name).toEqual('GET /users/[id]');
      expect(spanToJSON(kitRootSpan).attributes?.[SENTRY_SEGMENT_NAME_SOURCE]).toEqual('route');
      expect(spanToJSON(kitRootSpan).attributes?.[HTTP_ROUTE]).toEqual('/users/[id]');
      kitRootSpan.end();
    });

    it('sets the response status on the sveltekit root span', async () => {
      const kitRootSpan = SentryCore.startInactiveSpan({ name: 'sveltekit.handle.root' });

      await sentryHandle()({
        event: mockEvent({ tracing: { enabled: true, root: kitRootSpan } }),
        resolve: () => Promise.resolve(new Response('error', { status: 500 })),
      });
      kitRootSpan.end();

      expect(spanToJSON(kitRootSpan).status).toEqual('error');
      expect(spanToJSON(kitRootSpan).attributes?.[HTTP_RESPONSE_STATUS_CODE]).toEqual(500);
    });

    it('starts a child span for nested server calls (i.e. if there is an active span)', async () => {
      let _span: Span | undefined = undefined;
      let txnCount = 0;
      client.on('spanEnd', span => {
        if (span === getRootSpan(span)) {
          _span = span;
          ++txnCount;
        }
      });

      try {
        await sentryHandle()({
          event: mockEvent(),
          resolve: async _ => {
            // simulating a nested load call:
            await sentryHandle()({
              event: mockEvent({ route: { id: 'api/users/details/[id]' }, isSubRequest: true }),
              resolve: resolve(type, isError),
            });
            return mockResponse;
          },
        });
      } catch {
        //
      }

      expect(txnCount).toEqual(1);
      expect(_span!).toBeDefined();

      expect(spanToJSON(_span!).name).toEqual('GET /users/[id]');
      expect(spanToJSON(_span!).attributes['sentry.op']).toEqual('http.server');
      expect(spanToJSON(_span!).status).toEqual(isError ? 'error' : 'ok');
      expect(spanToJSON(_span!).attributes?.[SENTRY_SEGMENT_NAME_SOURCE]).toEqual('route');

      expect(spanToJSON(_span!).end_timestamp).toBeDefined();

      const spans = getSpanDescendants(_span!).map(spanToJSON);

      expect(spans).toHaveLength(2);
      expect(spans).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'GET /users/[id]',
            attributes: expect.objectContaining({ 'sentry.op': 'http.server' }),
          }),
          expect.objectContaining({
            name: 'GET api/users/details/[id]',
            attributes: expect.objectContaining({ 'sentry.op': 'http.server' }),
          }),
        ]),
      );
    });

    it('starts a span from sentry-trace header and creates the DSC from it', async () => {
      const event = mockEvent({
        request: {
          method: 'GET',
          headers: {
            get: (key: string) => {
              if (key === 'sentry-trace') {
                return '1234567890abcdef1234567890abcdef-1234567890abcdef-1';
              }

              return null;
            },
          },
        },
      });

      let _span: Span | undefined = undefined;
      client.on('spanEnd', span => {
        if (span === getRootSpan(span)) {
          _span = span;
        }
      });

      let envelopeHeaders: EventEnvelopeHeaders | undefined = undefined;
      client.on('beforeEnvelope', env => {
        envelopeHeaders = env[0] as EventEnvelopeHeaders;
      });

      try {
        await sentryHandle()({ event, resolve: resolve(type, isError) });
      } catch {
        //
      }

      // The transaction is captured on a debounce (deferred so children ending after the root still
      // join it), so flush to emit the envelope before asserting its trace header.
      await client.flush();

      expect(_span).toBeDefined();
      expect(_span!.spanContext().traceId).toEqual('1234567890abcdef1234567890abcdef');
      expect(spanToJSON(_span!).parent_span_id).toEqual('1234567890abcdef');
      expect(spanIsSampled(_span!)).toEqual(true);
      // Assert the scope's `sample_rand` rather than just any number, so a freshly-minted rand would fail.
      const scopeSampleRand = getCapturedScopesOnSpan(_span!).scope!.getPropagationContext().sampleRand;
      expect(envelopeHeaders!.trace).toEqual({
        environment: 'production',
        public_key: 'examplePublicKey',
        trace_id: '1234567890abcdef1234567890abcdef',
        transaction: 'GET /users/[id]',
        sampled: 'true',
        sample_rate: '1',
        sample_rand: scopeSampleRand.toString(),
      });
    });

    it('creates a transaction with dynamic sampling context from baggage header', async () => {
      const event = mockEvent({
        request: {
          headers: {
            get: (key: string) => {
              if (key === 'sentry-trace') {
                return '1234567890abcdef1234567890abcdef-1234567890abcdef-1';
              }

              if (key === 'baggage') {
                return (
                  'sentry-environment=production,sentry-release=1.0.0,sentry-transaction=dogpark,' +
                  'sentry-public_key=dogsarebadatkeepingsecrets,' +
                  'sentry-trace_id=1234567890abcdef1234567890abcdef,sentry-sample_rate=1,' +
                  'sentry-sample_rand=0.42'
                );
              }

              return null;
            },
          },
        },
      });

      let _span: Span | undefined = undefined;
      client.on('spanEnd', span => {
        if (span === getRootSpan(span)) {
          _span = span;
        }
      });

      let envelopeHeaders: EventEnvelopeHeaders | undefined = undefined;
      client.on('beforeEnvelope', env => {
        envelopeHeaders = env[0] as EventEnvelopeHeaders;
      });

      try {
        await sentryHandle()({ event, resolve: resolve(type, isError) });
      } catch {
        //
      }

      // The transaction is captured on a debounce (deferred so children ending after the root still
      // join it), so flush to emit the envelope before asserting its trace header.
      await client.flush();

      expect(_span!).toBeDefined();
      expect(envelopeHeaders!.trace).toEqual({
        environment: 'production',
        release: '1.0.0',
        public_key: 'dogsarebadatkeepingsecrets',
        sample_rate: '1',
        trace_id: '1234567890abcdef1234567890abcdef',
        transaction: 'dogpark',
        sample_rand: '0.42',
      });
    });

    it('send errors to Sentry', async () => {
      try {
        await sentryHandle()({ event: mockEvent(), resolve: resolve(type, isError) });
      } catch {
        expect(mockCaptureException).toBeCalledTimes(1);
        expect(mockCaptureException).toBeCalledWith(expect.any(Error), {
          mechanism: { handled: false, type: 'auto.function.sveltekit.handle' },
        });
      }
    });

    it("doesn't send redirects in a request handler to Sentry", async () => {
      try {
        await sentryHandle()({ event: mockEvent(), resolve: resolve(type, false, 'redirect') });
      } catch {
        expect(mockCaptureException).toBeCalledTimes(0);
      }
    });

    it("doesn't send Http 4xx errors in a request handler to Sentry", async () => {
      try {
        await sentryHandle()({ event: mockEvent(), resolve: resolve(type, false, 'http') });
      } catch {
        expect(mockCaptureException).toBeCalledTimes(0);
      }
    });

    it('calls `transformPageChunk`', async () => {
      const mockResolve = vi.fn().mockImplementation(resolve(type, isError));
      const event = mockEvent();
      try {
        await sentryHandle()({ event, resolve: mockResolve });
      } catch (e) {
        expect(e).toBeInstanceOf(Error);
        // @ts-expect-error - this is fine
        expect(e.message).toEqual(type);
      }

      expect(mockResolve).toHaveBeenCalledTimes(1);
      expect(mockResolve).toHaveBeenCalledWith(event, { transformPageChunk: expect.any(Function) });
    });

    it("doesn't create a transaction if there's no route", async () => {
      let _span: Span | undefined = undefined;
      client.on('spanEnd', span => {
        if (span === getRootSpan(span)) {
          _span = span;
        }
      });

      try {
        await sentryHandle()({ event: mockEvent({ route: undefined }), resolve: resolve(type, isError) });
      } catch {
        //
      }

      expect(_span!).toBeUndefined();
    });

    it("Creates a transaction if there's no route but `handleUnknownRequests` is true", async () => {
      let _span: Span | undefined = undefined;
      client.on('spanEnd', span => {
        if (span === getRootSpan(span)) {
          _span = span;
        }
      });

      try {
        await sentryHandle({ handleUnknownRoutes: true })({
          event: mockEvent({ route: undefined }),
          resolve: resolve(type, isError),
        });
      } catch {
        //
      }

      expect(_span!).toBeDefined();
    });

    it("doesn't create an isolation scope when the `_sentrySkipRequestIsolation` local is set", async () => {
      const withIsolationScopeSpy = vi.spyOn(SentryCore, 'withIsolationScope');
      const continueTraceSpy = vi.spyOn(SentryCore, 'continueTrace');

      try {
        await sentryHandle({ handleUnknownRoutes: true })({
          event: { ...mockEvent({ route: undefined }), locals: { _sentrySkipRequestIsolation: true } },
          resolve: resolve(type, isError),
        });
      } catch {
        //
      }

      expect(withIsolationScopeSpy).not.toHaveBeenCalled();
      expect(continueTraceSpy).not.toHaveBeenCalled();
    });
  });
});

describe('sentryHandle on Vercel ISR', () => {
  it('writes the trace of the request span as the cache origin of a request that Vercel marks as an ISR render', async () => {
    const event = mockEvent({
      request: new Request('https://shop.example.com/pricing', { headers: { 'x-vercel-isr': '1' } }),
      url: new URL('https://shop.example.com/pricing'),
      route: { id: '/pricing' },
    });
    let html: string | undefined;
    let requestSpan: Span | undefined;

    await sentryHandle({ injectFetchProxyScript: false })({
      event,
      resolve: async (_event, opts) => {
        requestSpan = SentryCore.getActiveSpan();
        html =
          (await opts?.transformPageChunk?.({
            html: '<html><head></head><body><script>kit.start(app, element, { node_ids: [0, 1] })</script></body></html>',
            done: true,
          })) ?? undefined;
        return mockResponse;
      },
    });

    const { traceId, spanId } = requestSpan!.spanContext();
    const renderStart = Math.floor(spanToJSON(requestSpan!).start_timestamp);
    expect(html).toBe(
      `<html><head>\n<meta name="sentry-cache-origin" content="${traceId}-${spanId}-1"/>\n<meta name="sentry-render-start" content="${renderStart}"/></head><body><script>kit.start(app, element, { node_ids: [0, 1] })</script></body></html>`,
    );
  });
});

describe('addSentryCodeToPage', () => {
  const RENDER_START = 1_700_000_000;
  const REQUEST_START = RENDER_START - 100;

  const html = `<!DOCTYPE html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <link rel="icon" href="%sveltekit.assets%/favicon.png" />
      <meta name="viewport" content="width=device-width" />
    </head>
    <body data-sveltekit-preload-data="hover">
      <div style="display: contents">%sveltekit.body%</div>
    </body>
  </html>`;

  const withBootScript = (startArgs: string): string =>
    html.replace(
      '%sveltekit.body%',
      `<h1>Pricing</h1>
        <script>
          {
            __sveltekit_1x2y3z = { base: new URL(".", location).pathname.slice(0, -1) };
            const element = document.currentScript.parentElement;
            Promise.all([import("./_app/immutable/entry/start.B1c2D3e4.js"), import("./_app/immutable/entry/app.F5g6H7i8.js")]).then(([kit, app]) => {
              kit.start(${startArgs});
            });
          }
        </script>`,
    );
  const serverRenderedHtml = withBootScript(`app, element, {
                node_ids: [0, 4],
                data: [null,{type:"data",data:{plans:3},uses:{}}],
                form: null,
                error: null
              }`);
  const clientShellHtml = withBootScript('app, element');

  it("Adds add meta tags and fetch proxy script if there's no active transaction", () => {
    const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: true, requestStart: REQUEST_START });
    const transformed = transformPageChunk({ html, done: true });

    expect(transformed).toContain('<meta name="sentry-trace"');
    expect(transformed).toContain('<meta name="baggage"');
    expect(transformed).not.toContain('sentry-transaction=');
    expect(transformed).toContain(`<script>${FETCH_PROXY_SCRIPT}</script>`);
  });

  it('adds meta tags and the fetch proxy script if there is an active transaction', () => {
    const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: true, requestStart: REQUEST_START });
    SentryCore.startSpan({ name: 'test' }, () => {
      const transformed = transformPageChunk({ html, done: true }) as string;

      expect(transformed).toContain('<meta name="sentry-trace"');
      expect(transformed).toContain('<meta name="baggage"');
      expect(transformed).toContain('sentry-transaction=test');
      expect(transformed).toContain(`<script>${FETCH_PROXY_SCRIPT}</script>`);
    });
  });

  it('does not add the cache origin marker to a page rendered for a request', () => {
    const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: false, requestStart: REQUEST_START });

    const transformed = transformPageChunk({ html: serverRenderedHtml, done: true });

    expect(transformed).toContain('<meta name="sentry-trace"');
    expect(transformed).not.toContain('sentry-cache-origin');
  });

  it('does not add the fetch proxy script if the `injectFetchProxyScript` option is false', () => {
    const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: false, requestStart: REQUEST_START });
    const transformed = transformPageChunk({ html, done: true }) as string;

    expect(transformed).toContain('<meta name="sentry-trace"');
    expect(transformed).toContain('<meta name="baggage"');
    expect(transformed).not.toContain(`<script >${FETCH_PROXY_SCRIPT}</script>`);
  });

  describe('while SvelteKit builds the app', () => {
    beforeEach(() => {
      vi.stubEnv('_SENTRY_SVELTEKIT_BUILDING', 'true');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it('replaces the trace meta tags of a server-rendered page with an empty cache origin marker and the request start', () => {
      const transformPageChunk = addSentryCodeToPage({
        injectFetchProxyScript: false,
        requestStart: REQUEST_START + 0.9,
      });

      const transformed = transformPageChunk({ html: serverRenderedHtml, done: true });

      expect(transformed).toBe(
        serverRenderedHtml.replace(
          '<head>',
          `<head>\n<meta name="sentry-cache-origin" content=""/>\n<meta name="sentry-render-start" content="${REQUEST_START}"/>`,
        ),
      );
    });

    it('adds no meta tags to a client-side shell, such as an `ssr = false` page or the fallback page', () => {
      const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: false, requestStart: REQUEST_START });

      const transformed = transformPageChunk({ html: clientShellHtml, done: true });

      expect(transformed).toBe(clientShellHtml);
    });

    it('still adds the fetch proxy script', () => {
      const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: true, requestStart: REQUEST_START });

      const transformed = transformPageChunk({ html: clientShellHtml, done: true });

      expect(transformed).toContain(`<script>${FETCH_PROXY_SCRIPT}</script>`);
    });
  });

  describe('with a release from the build', () => {
    beforeEach(() => {
      (globalThis as { __sentry_sveltekit_release?: string }).__sentry_sveltekit_release = '1.0.0"><script>x</script>';
    });

    afterEach(() => {
      delete (globalThis as { __sentry_sveltekit_release?: string }).__sentry_sveltekit_release;
      vi.unstubAllEnvs();
    });

    it('adds the escaped release meta tag', () => {
      const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: false, requestStart: REQUEST_START });

      const transformed = transformPageChunk({ html, done: true });

      expect(transformed).toContain(
        '<head>\n<meta name="sentry-release" content="1.0.0&quot;&gt;&lt;script&gt;x&lt;/script&gt;"/><meta name="sentry-trace"',
      );
    });

    // Every visitor gets the same build, so pages SvelteKit renders at build time need the release too
    it('adds the release meta tag to a client-side shell while SvelteKit builds the app', () => {
      vi.stubEnv('_SENTRY_SVELTEKIT_BUILDING', 'true');
      const transformPageChunk = addSentryCodeToPage({ injectFetchProxyScript: false, requestStart: REQUEST_START });

      const transformed = transformPageChunk({ html: clientShellHtml, done: true });

      expect(transformed).toBe(
        clientShellHtml.replace(
          '<head>',
          '<head>\n<meta name="sentry-release" content="1.0.0&quot;&gt;&lt;script&gt;x&lt;/script&gt;"/>',
        ),
      );
    });
  });

  describe('while Vercel renders a page for its ISR cache', () => {
    it('replaces the trace meta tags of a server-rendered page with the cache origin of this render', () => {
      const transformPageChunk = addSentryCodeToPage({
        injectFetchProxyScript: false,
        isVercelIsrRender: true,
        requestStart: REQUEST_START,
      });

      const transformed = SentryCore.startSpan({ name: 'GET /pricing', startTime: RENDER_START }, span => {
        const { traceId, spanId } = span.spanContext();
        return { html: transformPageChunk({ html: serverRenderedHtml, done: true }), traceId, spanId };
      });

      expect(transformed.html).toBe(
        serverRenderedHtml.replace(
          '<head>',
          `<head>\n<meta name="sentry-cache-origin" content="${transformed.traceId}-${transformed.spanId}-1"/>\n<meta name="sentry-render-start" content="${RENDER_START}"/>`,
        ),
      );
    });

    it('uses the root span of the request as the cache origin while a child span is active', () => {
      const transformPageChunk = addSentryCodeToPage({
        injectFetchProxyScript: false,
        isVercelIsrRender: true,
        requestStart: REQUEST_START,
      });

      const transformed = SentryCore.startSpan({ name: 'GET /pricing', startTime: RENDER_START }, rootSpan =>
        SentryCore.startSpan({ name: 'sveltekit.resolve', startTime: RENDER_START + 5 }, () => {
          const { traceId, spanId } = rootSpan.spanContext();
          return { html: transformPageChunk({ html: serverRenderedHtml, done: true }), traceId, spanId };
        }),
      );

      expect(transformed.html).toBe(
        serverRenderedHtml.replace(
          '<head>',
          `<head>\n<meta name="sentry-cache-origin" content="${transformed.traceId}-${transformed.spanId}-1"/>\n<meta name="sentry-render-start" content="${RENDER_START}"/>`,
        ),
      );
    });

    it('adds no meta tags to a client-side shell', () => {
      const transformPageChunk = addSentryCodeToPage({
        injectFetchProxyScript: false,
        isVercelIsrRender: true,
        requestStart: REQUEST_START,
      });

      const transformed = transformPageChunk({ html: clientShellHtml, done: true });

      expect(transformed).toBe(clientShellHtml);
    });
  });
});

describe('isFetchProxyRequired', () => {
  it.each(['2.16.0', '2.16.1', '2.17.0', '3.0.0', '3.0.0-alpha.0'])(
    'returns false if the version is greater than or equal to 2.16.0 (%s)',
    version => {
      expect(isFetchProxyRequired(version)).toBe(false);
    },
  );

  it.each(['2.15.0', '2.15.1', '1.30.0', '1.0.0'])('returns true if the version is lower than 2.16.0 (%s)', version => {
    expect(isFetchProxyRequired(version)).toBe(true);
  });

  it.each(['invalid', 'a.b.c'])('returns true for an invalid version (%s)', version => {
    expect(isFetchProxyRequired(version)).toBe(true);
  });
});
