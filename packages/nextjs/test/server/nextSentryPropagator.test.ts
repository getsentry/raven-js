import type { Span } from '@opentelemetry/api';
import { context, propagation, ROOT_CONTEXT, trace } from '@opentelemetry/api';
import {
  getCurrentScope,
  getDynamicSamplingContextFromSpan,
  GLOBAL_OBJ,
  setCurrentClient,
  spanToJSON,
  startSpan,
} from '@sentry/core';
import { NodeClient, getDefaultIntegrations } from '@sentry/node';
import { SentryPropagator, SentryTracerProvider } from '@sentry/opentelemetry';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ATTR_NEXT_SPAN_NAME, ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';
import { NextSentryPropagator, registerNextSentryPropagator } from '../../src/server/nextSentryPropagator';
import { isPrerenderContext, isPrerenderSpanStart } from '../../src/server/prerenderContext';

const PRERENDER_SPAN_OPTIONS = {
  attributes: {
    [ATTR_NEXT_SPAN_TYPE]: 'AppRender.getBodyResult',
    [ATTR_NEXT_SPAN_NAME]: 'prerender route (app) /[id]',
  },
};

const RENDER_START = 1_700_000_000;

const RENDER_SPAN_OPTIONS = {
  attributes: {
    [ATTR_NEXT_SPAN_TYPE]: 'AppRender.getBodyResult',
    [ATTR_NEXT_SPAN_NAME]: 'render route (app) /blocking',
  },
};

// Next.js collects the meta tag values with an array carrier, see `getTracePropagationData` of its tracer.
function inject(): Record<string, string> {
  const entries: Array<{ key: string; value: string }> = [];
  propagation.inject(context.active(), entries, {
    set: (c, key, value) => (c as typeof entries).push({ key, value }),
  });
  return Object.fromEntries(entries.map(({ key, value }) => [key, value]));
}

function injectHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  propagation.inject(context.active(), headers);
  return headers;
}

function setup(tracesSampleRate: number): void {
  const client = new NodeClient({
    dsn: 'https://public@dsn.ingest.sentry.io/1337',
    tracesSampleRate,
    enableOpenTelemetrySetup: true,
    integrations: getDefaultIntegrations({}),
    stackParser: () => [],
    transport: () => ({ send: () => Promise.resolve({}), flush: () => Promise.resolve(true) }),
  });
  setCurrentClient(client);
  client.init();

  const provider = new SentryTracerProvider();
  trace.setGlobalTracerProvider(provider);
  propagation.setGlobalPropagator(new SentryPropagator());
  registerNextSentryPropagator(provider);
}

describe('NextSentryPropagator', () => {
  beforeEach(() => setup(1));

  afterEach(() => {
    getCurrentScope().setClient(undefined);
    trace.disable();
    context.disable();
    propagation.disable();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    delete (GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryDeterministicPrerenders?: string })
      ._sentryDeterministicPrerenders;
  });

  it('replaces the registered global propagator', () => {
    const injectSpy = vi.spyOn(NextSentryPropagator.prototype, 'inject');
    inject();
    expect(injectSpy).toHaveBeenCalledTimes(1);
  });

  it('hands out trace context while a route is rendered for a request', () => {
    trace.getTracer('next.js').startActiveSpan('render route (app) /blocking', RENDER_SPAN_OPTIONS, span => {
      expect(isPrerenderContext(context.active())).toBe(false);
      expect(inject()).toEqual({
        'sentry-trace': `${span.spanContext().traceId}-${span.spanContext().spanId}-1`,
        baggage: expect.stringContaining('sentry-trace_id='),
      });
      span.end();
    });
  });

  it('hands out only the trace and the start of the prerender while a route is prerendered', () => {
    const options = { ...PRERENDER_SPAN_OPTIONS, startTime: (RENDER_START + 0.9) * 1000 };
    trace.getTracer('next.js').startActiveSpan('prerender route (app) /[id]', options, span => {
      expect(isPrerenderContext(context.active())).toBe(true);
      expect(inject()).toEqual({
        'sentry-cache-origin': `${span.spanContext().traceId}-${span.spanContext().spanId}-1`,
        'sentry-render-start': String(RENDER_START),
      });
      span.end();
    });
  });

  it('keeps propagating to outgoing requests while a route is prerendered', () => {
    trace.getTracer('next.js').startActiveSpan('prerender route (app) /[id]', PRERENDER_SPAN_OPTIONS, span => {
      expect(inject()).toEqual({
        'sentry-cache-origin': expect.stringMatching(/-1$/),
        'sentry-render-start': expect.stringMatching(/^\d+$/),
      });
      expect(injectHeaders()['sentry-trace']).toBe(`${span.spanContext().traceId}-${span.spanContext().spanId}-1`);
      span.end();
    });
  });

  it('hands out only the cache origin inside a span nested in a prerender', () => {
    trace.getTracer('next.js').startActiveSpan('prerender route (app) /[id]', PRERENDER_SPAN_OPTIONS, span => {
      startSpan({ name: 'server component' }, () => {
        expect(Object.keys(inject())).toEqual(['sentry-cache-origin', 'sentry-render-start']);
      });
      span.end();
    });
  });

  it('hands out only an empty cache origin while a route is prerendered in an unsampled trace', () => {
    setup(0);

    trace.getTracer('next.js').startActiveSpan('GET /[id]', span => {
      expect(span.isRecording()).toBe(false);
      expect(inject()['sentry-trace']).toMatch(/-0$/);

      trace
        .getTracer('next.js')
        .startActiveSpan('prerender route (app) /[id]', PRERENDER_SPAN_OPTIONS, prerenderSpan => {
          expect(prerenderSpan.isRecording()).toBe(false);
          expect(inject()).toEqual({ 'sentry-cache-origin': '' });
          prerenderSpan.end();
        });
      span.end();
    });
  });

  it.each([
    ['the env variable', () => vi.stubEnv('_sentryDeterministicPrerenders', 'true')],
    [
      'the injected global',
      () => {
        (GLOBAL_OBJ as typeof GLOBAL_OBJ & { _sentryDeterministicPrerenders?: string })._sentryDeterministicPrerenders =
          'true';
      },
    ],
  ])(
    'hands out only an empty cache origin for a sampled prerender with `deterministicPrerenders` from %s',
    (_, enable) => {
      enable();

      trace.getTracer('next.js').startActiveSpan('prerender route (app) /[id]', PRERENDER_SPAN_OPTIONS, span => {
        expect(span.isRecording()).toBe(true);
        expect(inject()).toEqual({ 'sentry-cache-origin': '' });
        expect(injectHeaders()['sentry-trace']).toBe(`${span.spanContext().traceId}-${span.spanContext().spanId}-1`);
        span.end();
      });
    },
  );

  it('recognizes a prerender span that was started inactive and activated by the caller', () => {
    const span = trace.getTracer('next.js').startSpan('prerender route (app) /[id]', PRERENDER_SPAN_OPTIONS);
    context.with(trace.setSpan(context.active(), span), () => {
      expect(isPrerenderContext(context.active())).toBe(true);
      expect(Object.keys(inject())).toEqual(['sentry-cache-origin', 'sentry-render-start']);
    });
    span.end();

    const renderSpan = trace.getTracer('next.js').startSpan('render route (app) /blocking', RENDER_SPAN_OPTIONS);
    context.with(trace.setSpan(context.active(), renderSpan), () => {
      expect(inject()['sentry-trace']).toBeDefined();
    });
    renderSpan.end();
  });

  it('marks an explicitly passed context', () => {
    trace
      .getTracer('next.js')
      .startActiveSpan('prerender route (app) /[id]', PRERENDER_SPAN_OPTIONS, context.active(), span => {
        expect(isPrerenderContext(context.active())).toBe(true);
        expect(Object.keys(inject())).toEqual(['sentry-cache-origin', 'sentry-render-start']);
        span.end();
      });
  });

  describe.each(['BaseServer.handleRequest', 'Next.request'])('trace context hand-off from a %s span', spanType => {
    const HAND_OFF_SPAN_OPTIONS = { attributes: { [ATTR_NEXT_SPAN_TYPE]: spanType } };

    // What `getTraceContextHeaders` of the Next.js tracer does before it hands the trace of a proxy to its render: only
    // `traceparent` and `tracestate` of the carrier end up on the request headers of the render.
    function handOff(): { span: Span; requestHeaders: Record<string, string> } {
      return trace.getTracer('next.js').startActiveSpan('GET', HAND_OFF_SPAN_OPTIONS, span => {
        const { traceparent, tracestate } = injectHeaders();
        span.end();
        const requestHeaders: Record<string, string> = traceparent && tracestate ? { traceparent, tracestate } : {};
        return { span, requestHeaders };
      });
    }

    it('adds the traceparent and the tracestate of the span', () => {
      const { span, requestHeaders } = handOff();
      expect(requestHeaders).toEqual({
        traceparent: `00-${span.spanContext().traceId}-${span.spanContext().spanId}-01`,
        tracestate: expect.stringMatching(
          new RegExp(`^sentry-nextjs=chunks:\\d;span_id:${span.spanContext().spanId};`),
        ),
      });
    });

    it('continues the span in the render, with its dynamic sampling context', () => {
      const { span, requestHeaders } = handOff();

      const ctx = propagation.extract(ROOT_CONTEXT, requestHeaders);
      expect(trace.getSpanContext(ctx)).toMatchObject({
        traceId: span.spanContext().traceId,
        spanId: span.spanContext().spanId,
        isRemote: true,
      });

      context.with(ctx, () => {
        startSpan({ name: 'GET /page' }, renderSpan => {
          expect(spanToJSON(renderSpan).parent_span_id).toBe(span.spanContext().spanId);
          expect(getDynamicSamplingContextFromSpan(renderSpan)).toEqual(getDynamicSamplingContextFromSpan(span));
        });
      });
    });

    it('prefers the hand-off over the sentry-trace the proxy received', () => {
      const incoming = { 'sentry-trace': '12312012123120121231201212312012-1121201211212012-1' };
      // As in next-server: the proxy continues the trace of the request, and the render gets the same request headers.
      const { span, requestHeaders } = context.with(propagation.extract(ROOT_CONTEXT, incoming), handOff);
      expect(requestHeaders.tracestate).toContain(';parent:1121201211212012');

      const ctx = propagation.extract(ROOT_CONTEXT, { ...incoming, ...requestHeaders });
      expect(trace.getSpanContext(ctx)?.spanId).toBe(span.spanContext().spanId);
    });

    it('prefers a newer sentry-trace of a request the proxy forwarded its headers on', () => {
      const { requestHeaders } = handOff();

      // E.g. `fetch(url, { headers: request.headers })` in a proxy that received no `sentry-trace`: the fetch
      // instrumentation adds the one of its span.
      const ctx = propagation.extract(ROOT_CONTEXT, {
        ...requestHeaders,
        'sentry-trace': '12312012123120121231201212312012-2222222222222222-1',
      });
      expect(trace.getSpanContext(ctx)?.spanId).toBe('2222222222222222');
    });

    it('hands an unsampled trace over, so the render is not sampled either', () => {
      setup(0);
      const { span, requestHeaders } = handOff();
      expect(span.isRecording()).toBe(false);
      expect(requestHeaders.traceparent).toBe(`00-${span.spanContext().traceId}-${span.spanContext().spanId}-00`);

      context.with(propagation.extract(ROOT_CONTEXT, requestHeaders), () => {
        startSpan({ name: 'GET /page' }, renderSpan => {
          expect(renderSpan.isRecording()).toBe(false);
          expect(renderSpan.spanContext().traceId).toBe(span.spanContext().traceId);
        });
      });
    });

    it('recognizes a span that was started inactive and activated by the caller', () => {
      const span = trace.getTracer('next.js').startSpan('GET', HAND_OFF_SPAN_OPTIONS);
      context.with(trace.setSpan(context.active(), span), () => {
        expect(Object.keys(injectHeaders())).toEqual(['sentry-trace', 'baggage', 'traceparent', 'tracestate']);
      });
      span.end();
    });

    it('adds no trace context of its own outside of the span', () => {
      trace.getTracer('next.js').startActiveSpan('GET', HAND_OFF_SPAN_OPTIONS, span => {
        startSpan({ name: 'outgoing request' }, () => {
          expect(Object.keys(injectHeaders())).toEqual(['sentry-trace', 'baggage']);
        });
        span.end();
      });
    });

    it('adds no trace context of its own to the meta tags of a document', () => {
      trace.getTracer('next.js').startActiveSpan('GET', HAND_OFF_SPAN_OPTIONS, span => {
        expect(Object.keys(inject())).toEqual(['sentry-trace', 'baggage']);
        span.end();
      });
    });
  });

  it('does not continue a traceparent without the tracestate of a hand-off', () => {
    const ctx = propagation.extract(ROOT_CONTEXT, {
      traceparent: '00-12312012123120121231201212312012-1121201211212012-01',
      tracestate: 'vendor=value',
    });
    expect(trace.getSpanContext(ctx)).toBeUndefined();
  });

  it('does not mistake other Next.js spans for a prerender', () => {
    expect(
      isPrerenderSpanStart('prerender route (app) /x', {
        attributes: { [ATTR_NEXT_SPAN_TYPE]: 'NextNodeServer.getLayoutOrPageModule' },
      }),
    ).toBe(false);
    expect(isPrerenderSpanStart('prerender route (app) /x', undefined)).toBe(false);
    expect(isPrerenderSpanStart('prerender route (app) /x', PRERENDER_SPAN_OPTIONS)).toBe(true);
  });
});
