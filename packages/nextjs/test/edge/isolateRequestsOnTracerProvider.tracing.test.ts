import type { Tracer } from '@opentelemetry/api';
import { trace } from '@opentelemetry/api';
import { getIsolationScope } from '@sentry/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { ATTR_NEXT_SPAN_TYPE } from '../../src/common/nextSpanAttributes';
import { init } from '../../src/edge';

const requestSpanOptions = { attributes: { [ATTR_NEXT_SPAN_TYPE]: 'BaseServer.handleRequest' } };

describe('isolateRequestsOnTracerProvider with tracing enabled', () => {
  let tracer: Tracer;

  beforeAll(() => {
    init({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      tracesSampleRate: 1,
      ignoreSpans: ['ignored request'],
    });
    tracer = trace.getTracer('next.js');
  });

  it('runs a recorded request span in a forked isolation scope', () => {
    const isolationScope = getIsolationScope();

    const isolationScopeInsideSpan = tracer.startActiveSpan('request', requestSpanOptions, span => {
      expect(span.isRecording()).toBe(true);
      return getIsolationScope();
    });

    expect(isolationScopeInsideSpan).not.toBe(isolationScope);
  });

  it('runs a request span dropped by `ignoreSpans` in a forked isolation scope', () => {
    const isolationScope = getIsolationScope();

    const isolationScopeInsideSpan = tracer.startActiveSpan('ignored request', requestSpanOptions, span => {
      expect(span.isRecording()).toBe(false);
      return getIsolationScope();
    });

    expect(isolationScopeInsideSpan).not.toBe(isolationScope);
  });
});
