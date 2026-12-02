import type { Context, Span, SpanOptions } from '@opentelemetry/api';
import { trace } from '@opentelemetry/api';
import {
  baggageHeaderToDynamicSamplingContext,
  dynamicSamplingContextToSentryBaggageHeader,
  extractTraceparentData,
  generateTraceparentHeader,
  sentryTraceFromTraceparent,
} from '@sentry/core';
import { ATTR_NEXT_SPAN_TYPE } from '../nextSpanAttributes';

const TRACESTATE_KEY = 'sentry-nextjs';

// The longest value of a `tracestate` list member, see https://www.w3.org/TR/trace-context/#value
const MAX_TRACESTATE_VALUE_LENGTH = 256;

// Dropped one by one, in this order, while the value is too long. The remaining keys, such as `org_id` and the
// sampling decision, keep the render in the trace and sampled like the proxy.
const DROPPABLE_DSC_KEYS = ['transaction', 'replay_id', 'release', 'environment'];

// The spans that are active when Next.js reads the trace context it hands from a proxy to its render: the
// middleware pass of `BaseServer.handleRequest` in next-server, or the root span the proxy entrypoint inserts when it
// runs on its own (Vercel, adapters).
const HAND_OFF_SPAN_TYPES = ['BaseServer.handleRequest', 'Next.request'];

// Marked when they start, because an unsampled span carries no attributes to recognize it by later.
const handOffSpans = new WeakSet<Span>();

/**
 * Whether these are the start options of a span Next.js reads the trace context in to hand it from a proxy to its
 * render.
 *
 * @internal
 */
export function isTraceHandOffSpanStart(options: SpanOptions | undefined): boolean {
  const spanType = options?.attributes?.[ATTR_NEXT_SPAN_TYPE];
  return typeof spanType === 'string' && HAND_OFF_SPAN_TYPES.includes(spanType);
}

/**
 * Marks a span whose start options `isTraceHandOffSpanStart` recognized.
 *
 * @internal
 */
export function markTraceHandOffSpan(span: Span): void {
  handOffSpans.add(span);
}

/**
 * Whether Next.js reads the trace context to hand it from a proxy to its render. Everything else that injects trace
 * context, such as an outgoing request, runs inside a child span of these spans.
 */
export function isTraceHandOffContext(ctx: Context): boolean {
  const span = trace.getSpan(ctx);
  return !!span && handOffSpans.has(span);
}

/**
 * Creates the W3C trace context Next.js hands from a proxy to its render. Next.js only hands over `traceparent` and
 * `tracestate`, so the `sentry-nextjs` entry of `tracestate` carries the dynamic sampling context of the `baggage`.
 * It also marks the `traceparent` as one the SDK created, the only kind `extractTraceHandOff` continues.
 */
export function createTraceHandOff(
  sentryTrace: string | undefined,
  baggage: string | undefined,
): { traceparent: string; tracestate: string } | undefined {
  const traceData = extractTraceparentData(sentryTrace);
  if (!traceData?.traceId || !traceData.parentSpanId) {
    return undefined;
  }

  const traceparent = generateTraceparentHeader(traceData.traceId, traceData.parentSpanId, traceData.parentSampled);
  const spanIdEntry = `span_id:${traceData.parentSpanId}`;
  // The trace ID is part of the `traceparent` already.
  const { trace_id: _traceId, ...dsc } = baggageHeaderToDynamicSamplingContext(baggage) ?? {};
  // Baggage values are percent-encoded, so they contain neither the `;` nor the `:` used to separate them here, nor
  // the `,` and `=` a `tracestate` value must not contain.
  const entries = new Map(
    Object.entries(dsc).map(([key, value]) => [key, `${encodeURIComponent(key)}:${encodeURIComponent(value)}`]),
  );
  const getValue = (): string => [spanIdEntry, ...entries.values()].join(';');

  for (const key of DROPPABLE_DSC_KEYS) {
    if (getValue().length <= MAX_TRACESTATE_VALUE_LENGTH) {
      break;
    }
    entries.delete(key);
  }

  // Without a dynamic sampling context, the render creates its own one, as for any incoming trace without one.
  const value = getValue();
  return {
    traceparent,
    tracestate: `${TRACESTATE_KEY}=${value.length <= MAX_TRACESTATE_VALUE_LENGTH ? value : spanIdEntry}`,
  };
}

/**
 * Returns the `sentry-trace` and `baggage` of a trace context `createTraceHandOff` created. Any other `traceparent`,
 * such as one of an upstream service, or one the proxy set on the request headers of the render itself, is not
 * continued.
 */
export function extractTraceHandOff(
  traceparent: string | string[] | undefined,
  tracestate: string | string[] | undefined,
): { 'sentry-trace': string; baggage?: string } | undefined {
  const traceparentValue = Array.isArray(traceparent) ? traceparent[0] : traceparent;
  const tracestateValue = Array.isArray(tracestate) ? tracestate.join(',') : tracestate;
  const sentryTrace = traceparentValue && sentryTraceFromTraceparent(traceparentValue);
  const traceData = extractTraceparentData(sentryTrace);
  if (!sentryTrace || !traceData?.traceId || !tracestateValue) {
    return undefined;
  }

  const entry = tracestateValue
    .split(',')
    .map(member => member.trim())
    .find(member => member.startsWith(`${TRACESTATE_KEY}=`));
  if (!entry) {
    return undefined;
  }

  const values: Record<string, string> = {};
  try {
    for (const pair of entry.slice(TRACESTATE_KEY.length + 1).split(';')) {
      const separatorIndex = pair.indexOf(':');
      if (separatorIndex > 0) {
        values[decodeURIComponent(pair.slice(0, separatorIndex))] = decodeURIComponent(pair.slice(separatorIndex + 1));
      }
    }
  } catch {
    return undefined;
  }

  const { span_id: spanId, ...dsc } = values;
  if (spanId !== traceData.parentSpanId) {
    return undefined;
  }

  const baggage = Object.keys(dsc).length
    ? dynamicSamplingContextToSentryBaggageHeader({ trace_id: traceData.traceId, ...dsc })
    : undefined;
  return baggage ? { 'sentry-trace': sentryTrace, baggage } : { 'sentry-trace': sentryTrace };
}
