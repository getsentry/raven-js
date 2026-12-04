import type { Span, SpanOptions, Tracer, TracerProvider } from '@opentelemetry/api';
import * as SentryCore from '@sentry/core';
import { getIsolationScope } from '@sentry/core';
import { setAsyncLocalStorageAsyncContextStrategy } from '@sentry/server-utils';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';
import { isolateRequestsOnTracerProvider } from '../../src/edge/isolateRequestsOnTracerProvider';

function createProvider(): TracerProvider {
  const tracer = {
    startSpan: vi.fn(),
    startActiveSpan: (_name: string, _options: SpanOptions, callback: (span: Span) => unknown) => callback({} as Span),
  } as unknown as Tracer;

  return { getTracer: () => tracer };
}

function isolationScopeInsideSpan(provider: TracerProvider, spanType: string): SentryCore.Scope {
  return provider
    .getTracer('next.js')
    .startActiveSpan('span', { attributes: { [ATTR_NEXT_SPAN_TYPE]: spanType } }, () => getIsolationScope());
}

describe('isolateRequestsOnTracerProvider', () => {
  beforeAll(() => {
    setAsyncLocalStorageAsyncContextStrategy();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    'BaseServer.handleRequest',
    'Middleware.execute',
    'Next.request',
    'AppRouteRouteHandlers.runHandler',
    'Node.runHandler',
  ])('runs %s spans in a forked isolation scope while tracing is disabled', spanType => {
    vi.spyOn(SentryCore, 'hasSpansEnabled').mockReturnValue(false);
    const provider = createProvider();
    isolateRequestsOnTracerProvider(provider);

    expect(isolationScopeInsideSpan(provider, spanType)).not.toBe(getIsolationScope());
  });

  it('does not fork the isolation scope for other span types', () => {
    vi.spyOn(SentryCore, 'hasSpansEnabled').mockReturnValue(false);
    const provider = createProvider();
    isolateRequestsOnTracerProvider(provider);

    expect(isolationScopeInsideSpan(provider, 'AppRender.getBodyResult')).toBe(getIsolationScope());
  });

  it('does not fork the isolation scope while tracing is enabled', () => {
    vi.spyOn(SentryCore, 'hasSpansEnabled').mockReturnValue(true);
    const provider = createProvider();
    isolateRequestsOnTracerProvider(provider);

    expect(isolationScopeInsideSpan(provider, 'BaseServer.handleRequest')).toBe(getIsolationScope());
  });

  it('wraps the tracers of a provider only once', () => {
    const provider = createProvider();
    isolateRequestsOnTracerProvider(provider);
    const getTracer = provider.getTracer;
    isolateRequestsOnTracerProvider(provider);

    expect(provider.getTracer).toBe(getTracer);
    expect(provider.getTracer('next.js')).toBe(provider.getTracer('next.js'));
  });
});
