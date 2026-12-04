import type { Span, Tracer, TracerProvider } from '@opentelemetry/api';
import { context, trace } from '@opentelemetry/api';
import type { Scope } from '@sentry/core';
import { getIsolationScope, withIsolationScope } from '@sentry/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';
import { init } from '../../src/edge';
import { isolateRequestsOnTracerProvider } from '../../src/edge/isolateRequestsOnTracerProvider';

function spanOptions(spanType: string): { attributes: Record<string, string> } {
  return { attributes: { [ATTR_NEXT_SPAN_TYPE]: spanType } };
}

describe('isolateRequestsOnTracerProvider', () => {
  let tracer: Tracer;

  beforeAll(() => {
    init({ dsn: 'https://public@dsn.ingest.sentry.io/1337' });
    // Next.js gets its tracer from the global OpenTelemetry API.
    tracer = trace.getTracer('next.js');
  });

  it.each([
    'BaseServer.handleRequest',
    'Middleware.execute',
    'Next.request',
    'AppRouteRouteHandlers.runHandler',
    'Node.runHandler',
  ])('runs %s spans in a forked isolation scope while tracing is disabled', spanType => {
    const isolationScope = getIsolationScope();

    const isolationScopeInsideSpan = tracer.startActiveSpan('request', spanOptions(spanType), () =>
      getIsolationScope(),
    );

    expect(isolationScopeInsideSpan).not.toBe(isolationScope);
  });

  it('forks the isolation scope when the span is started on an explicit context', () => {
    const isolationScope = getIsolationScope();

    const isolationScopeInsideSpan = tracer.startActiveSpan(
      'request',
      spanOptions('BaseServer.handleRequest'),
      context.active(),
      () => getIsolationScope(),
    );

    expect(isolationScopeInsideSpan).not.toBe(isolationScope);
  });

  it('forks the isolation scope of an explicit context, not of the active one', () => {
    const requestContext = withIsolationScope(isolationScope => {
      isolationScope.setTag('request', 'a');
      return context.active();
    });

    const tagsInsideSpan = withIsolationScope(isolationScope => {
      isolationScope.setTag('request', 'b');
      return tracer.startActiveSpan('request', spanOptions('BaseServer.handleRequest'), requestContext, () => {
        return getIsolationScope().getScopeData().tags;
      });
    });

    expect(tagsInsideSpan).toEqual({ request: 'a' });
  });

  it('forks the isolation scope only once for nested request spans', () => {
    const isolationScopes: Scope[] = [];

    tracer.startActiveSpan('request', spanOptions('Next.request'), () => {
      isolationScopes.push(getIsolationScope());
      tracer.startActiveSpan('middleware', spanOptions('Middleware.execute'), () => {
        isolationScopes.push(getIsolationScope());
      });
    });

    expect(isolationScopes[1]).toBe(isolationScopes[0]);
  });

  it('does not fork the isolation scope for other span types', () => {
    const isolationScope = getIsolationScope();

    expect(tracer.startActiveSpan('render', spanOptions('AppRender.getBodyResult'), () => getIsolationScope())).toBe(
      isolationScope,
    );
    expect(tracer.startActiveSpan('custom', () => getIsolationScope())).toBe(isolationScope);
  });

  it('wraps the tracers of a provider only once', () => {
    const providedTracer = { startSpan: () => ({}) as Span, startActiveSpan: () => undefined } as unknown as Tracer;
    const provider: TracerProvider = { getTracer: () => providedTracer };
    isolateRequestsOnTracerProvider(provider);
    const getTracer = provider.getTracer;
    isolateRequestsOnTracerProvider(provider);

    expect(provider.getTracer).toBe(getTracer);
    expect(provider.getTracer('next.js')).toBe(provider.getTracer('next.js'));
  });
});
