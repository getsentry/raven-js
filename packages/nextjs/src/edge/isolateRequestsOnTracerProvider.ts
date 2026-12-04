import type { Context, SpanOptions, Tracer, TracerProvider } from '@opentelemetry/api';
import { context, createContextKey } from '@opentelemetry/api';
import { withIsolationScope } from '@sentry/core';
import { ATTR_NEXT_SPAN_TYPE } from '../common/nextSpanAttributes';
import { REQUEST_ROOT_SPAN_TYPES } from '../common/utils/forkIsolationScopeForRootSpan';

const REQUEST_ISOLATED_CONTEXT_KEY = createContextKey('sentry.nextjs.request_isolated');

function isRequestRootSpanStart(options: SpanOptions | undefined): boolean {
  const spanType = options?.attributes?.[ATTR_NEXT_SPAN_TYPE];
  return typeof spanType === 'string' && REQUEST_ROOT_SPAN_TYPES.has(spanType);
}

function wrapTracer(tracer: Tracer): Tracer {
  const startActiveSpan = tracer.startActiveSpan.bind(tracer) as (name: string, ...args: unknown[]) => unknown;

  return {
    startSpan: (name, options, ctx) => tracer.startSpan(name, options, ctx),
    startActiveSpan: (name: string, ...args: unknown[]) => {
      const options = typeof args[0] === 'function' ? undefined : (args[0] as SpanOptions | undefined);
      const explicitContext = args.length === 3 ? (args[1] as Context) : undefined;

      if (
        !isRequestRootSpanStart(options) ||
        (explicitContext ?? context.active()).getValue(REQUEST_ISOLATED_CONTEXT_KEY)
      ) {
        return startActiveSpan(name, ...args);
      }

      if (explicitContext) {
        // Fork the isolation scope of the context the span is started on, not of the one that happens to be active.
        return context.with(explicitContext, () =>
          withIsolationScope(() =>
            startActiveSpan(name, args[0], explicitContext.setValue(REQUEST_ISOLATED_CONTEXT_KEY, true), args[2]),
          ),
        );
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
 * Makes a tracer provider run the spans Next.js starts per request in an isolation scope of their own.
 *
 * The `spanStart` hook forks the isolation scope too, but it does not run for every request: no span is recorded
 * while tracing is disabled, and an ignored span does not emit it. Next.js starts these spans through the tracer
 * for every request either way.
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
