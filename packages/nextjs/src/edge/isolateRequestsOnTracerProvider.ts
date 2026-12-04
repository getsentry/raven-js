import type { SpanOptions, Tracer, TracerProvider } from '@opentelemetry/api';
import { context, createContextKey } from '@opentelemetry/api';
import { hasSpansEnabled, withIsolationScope } from '@sentry/core';
import { ATTR_NEXT_SPAN_TYPE } from '../common/nextSpanAttributes';
import { REQUEST_ROOT_SPAN_TYPES } from '../common/utils/forkIsolationScopeForRootSpan';

const REQUEST_ISOLATED_CONTEXT_KEY = createContextKey('sentry.nextjs.request_isolated');

function isRequestRootSpanStart(options: SpanOptions | undefined): boolean {
  const spanType = options?.attributes?.[ATTR_NEXT_SPAN_TYPE];
  return typeof spanType === 'string' && REQUEST_ROOT_SPAN_TYPES.has(spanType);
}

function wrapTracer(tracer: Tracer): Tracer {
  return {
    startSpan: (name, options, ctx) => tracer.startSpan(name, options, ctx),
    startActiveSpan: (name: string, ...args: unknown[]) => {
      const startActiveSpan = tracer.startActiveSpan.bind(tracer) as (name: string, ...args: unknown[]) => unknown;
      const options = typeof args[0] === 'function' ? undefined : (args[0] as SpanOptions | undefined);

      // With tracing enabled, the `spanStart` hook forks the isolation scope for these spans.
      if (
        hasSpansEnabled() ||
        !isRequestRootSpanStart(options) ||
        context.active().getValue(REQUEST_ISOLATED_CONTEXT_KEY)
      ) {
        return startActiveSpan(name, ...args);
      }

      return withIsolationScope(() =>
        context.with(context.active().setValue(REQUEST_ISOLATED_CONTEXT_KEY, true), () =>
          startActiveSpan(name, ...args),
        ),
      );
    },
  };
}

const isolatingProviders = new WeakSet<TracerProvider>();

/**
 * Makes a tracer provider run the spans Next.js starts per request in an isolation scope of their own while tracing is
 * disabled. Without tracing no span is recorded, so the `spanStart` hook that forks the isolation scope never runs,
 * but Next.js still starts these spans through the tracer for every request.
 */
export function isolateRequestsOnTracerProvider(provider: TracerProvider): void {
  if (isolatingProviders.has(provider)) {
    return;
  }
  isolatingProviders.add(provider);

  const wrappedTracers = new WeakMap<Tracer, Tracer>();
  const getTracer = provider.getTracer.bind(provider);
  provider.getTracer = (...args) => {
    const tracer = getTracer(...args);
    let wrapped = wrappedTracers.get(tracer);
    if (!wrapped) {
      wrapped = wrapTracer(tracer);
      wrappedTracers.set(tracer, wrapped);
    }
    return wrapped;
  };
}
