import type { Context, Span, SpanOptions } from '@opentelemetry/api';
import { isSpanContextValid, trace } from '@opentelemetry/api';
import {
  baggageHeaderToDynamicSamplingContext,
  dynamicSamplingContextToSentryBaggageHeader,
  extractTraceparentData,
  generateTraceparentHeader,
  sentryTraceFromTraceparent,
} from '@sentry/core';
import { ATTR_NEXT_SPAN_TYPE } from '../nextSpanAttributes';

const TRACESTATE_KEY = 'sentry-nextjs';

// Entries over 128 characters are the first ones a vendor drops when it truncates `tracestate`, see
// https://www.w3.org/TR/trace-context/#tracestate-limits
const MAX_ENTRY_VALUE_LENGTH = 128;

// A single digit keeps the length of the `chunks:` pair fixed. Longer values hand over no dynamic sampling context.
const MAX_ENTRIES = 9;

// The spans that are active when Next.js reads the trace context it hands from a proxy to its render: the
// middleware pass of `BaseServer.handleRequest` in next-server, or the root span the proxy entrypoint inserts when it
// runs on its own (Vercel, adapters).
const HAND_OFF_SPAN_TYPES = ['BaseServer.handleRequest', 'Next.request'];

// Marked when they start, because an unsampled span carries no attributes to recognize it by later. The value is the
// ID of the span's parent, if it has one.
const handOffSpans = new WeakMap<Span, string | undefined>();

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
 * Marks a span whose start options `isTraceHandOffSpanStart` recognized, together with the parent it starts in.
 *
 * @internal
 */
export function markTraceHandOffSpan(span: Span, parentContext: Context, options: SpanOptions | undefined): void {
  const parent = options?.root ? undefined : trace.getSpanContext(parentContext);
  handOffSpans.set(span, parent && isSpanContextValid(parent) ? parent.spanId : undefined);
}

/**
 * The ID of the parent a hand-off span started in.
 */
export function getTraceHandOffParentSpanId(ctx: Context): string | undefined {
  const span = trace.getSpan(ctx);
  return span && handOffSpans.get(span);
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
 * `tracestate`, so the `sentry-nextjs` entries of `tracestate` carry the dynamic sampling context of the `baggage`,
 * split into entries of at most 128 characters: `sentry-nextjs`, `sentry-nextjs-1`, and so on. They also mark the
 * `traceparent` as one the SDK created, the only kind `extractTraceHandOff` continues, and name the parent of the
 * proxy span, which is the span of any `sentry-trace` the proxy received.
 */
export function createTraceHandOff(
  sentryTrace: string | undefined,
  baggage: string | undefined,
  parentSpanId?: string,
): { traceparent: string; tracestate: string } | undefined {
  const traceData = extractTraceparentData(sentryTrace);
  if (!traceData?.traceId || !traceData.parentSpanId) {
    return undefined;
  }

  const traceparent = generateTraceparentHeader(traceData.traceId, traceData.parentSpanId, traceData.parentSampled);
  // The trace ID is part of the `traceparent` already.
  const { trace_id: _traceId, ...dsc } = baggageHeaderToDynamicSamplingContext(baggage) ?? {};
  // Percent-encoded, so the pairs contain neither the `;` and `:` that separate them here, nor the `,` and `=` and
  // spaces a `tracestate` value must not contain.
  const header = `span_id:${traceData.parentSpanId}${parentSpanId ? `;parent:${parentSpanId}` : ''}`;
  const pairs = [
    header,
    ...Object.entries(dsc).map(([key, value]) => `${encodeURIComponent(key)}:${encodeURIComponent(value)}`),
  ].join(';');

  // Without a dynamic sampling context, the render creates its own one, as for any incoming trace without one.
  const chunks = splitIntoEntries(pairs) ?? [`chunks:1;${header}`];
  return {
    traceparent,
    tracestate: chunks.map((chunk, index) => `${getEntryKey(index)}=${chunk}`).join(','),
  };
}

function splitIntoEntries(pairs: string): string[] | undefined {
  const countPairLength = 'chunks:0;'.length;
  const count = Math.ceil((countPairLength + pairs.length) / MAX_ENTRY_VALUE_LENGTH);
  if (count > MAX_ENTRIES) {
    return undefined;
  }
  const value = `chunks:${count};${pairs}`;
  return Array.from({ length: count }, (_, index) =>
    value.slice(index * MAX_ENTRY_VALUE_LENGTH, (index + 1) * MAX_ENTRY_VALUE_LENGTH),
  );
}

function getEntryKey(index: number): string {
  return index ? `${TRACESTATE_KEY}-${index}` : TRACESTATE_KEY;
}

/**
 * Returns the `sentry-trace` and `baggage` of a trace context `createTraceHandOff` created. Any other `traceparent`,
 * such as one of an upstream service, or one the proxy set on the request headers of the render itself, is not
 * continued. When an entry got lost on the way, the trace is continued without the dynamic sampling context.
 *
 * A hand-off also stays on request headers that are forwarded further, for example by a proxy that passes its
 * request headers to another service. When that request has a `sentry-trace` other than the one the proxy received,
 * such as the one of its outgoing request span, it wins over the hand-off. The fetch instrumentations keep a
 * forwarded `sentry-trace`, though, so after a proxy that received one, the service continues the proxy span, one
 * step closer to the outgoing request span than the forwarded `sentry-trace` itself.
 */
export function extractTraceHandOff(
  traceparent: string | string[] | undefined,
  tracestate: string | string[] | undefined,
  incomingSentryTrace?: string | string[],
): { 'sentry-trace': string; baggage?: string } | undefined {
  const traceparentValue = Array.isArray(traceparent) ? traceparent[0] : traceparent;
  const tracestateValue = Array.isArray(tracestate) ? tracestate.join(',') : tracestate;
  const sentryTrace = traceparentValue && sentryTraceFromTraceparent(traceparentValue);
  const traceData = extractTraceparentData(sentryTrace);
  if (!sentryTrace || !traceData?.traceId || !tracestateValue) {
    return undefined;
  }

  const entries = new Map<string, string>();
  for (const member of tracestateValue.split(',')) {
    const separatorIndex = member.indexOf('=');
    if (separatorIndex > 0) {
      entries.set(member.slice(0, separatorIndex).trim(), member.slice(separatorIndex + 1).trim());
    }
  }

  // The first entry holds the `chunks`, `span_id` and `parent` pairs in full.
  const header = entries
    .get(TRACESTATE_KEY)
    ?.match(/^chunks:(\d);span_id:([0-9a-f]{16})(?:;parent:([0-9a-f]{16}))?(?:;|$)/);
  if (!header || header[2] !== traceData.parentSpanId) {
    return undefined;
  }

  const incomingSpanId = extractTraceparentData(
    Array.isArray(incomingSentryTrace) ? incomingSentryTrace[0] : incomingSentryTrace,
  )?.parentSpanId;
  if (incomingSpanId && incomingSpanId !== header[3] && incomingSpanId !== header[2]) {
    return undefined;
  }

  const chunks: string[] = [];
  for (let index = 0; index < Number(header[1]); index++) {
    const chunk = entries.get(getEntryKey(index));
    if (chunk === undefined) {
      return { 'sentry-trace': sentryTrace };
    }
    chunks.push(chunk);
  }

  const values: Record<string, string> = {};
  try {
    for (const pair of chunks.join('').split(';')) {
      const separatorIndex = pair.indexOf(':');
      if (separatorIndex > 0) {
        values[decodeURIComponent(pair.slice(0, separatorIndex))] = decodeURIComponent(pair.slice(separatorIndex + 1));
      }
    }
  } catch {
    return undefined;
  }

  const { chunks: _chunks, span_id: _spanId, parent: _parent, ...dsc } = values;
  const baggage = Object.keys(dsc).length
    ? dynamicSamplingContextToSentryBaggageHeader({ trace_id: traceData.traceId, ...dsc })
    : undefined;
  return baggage ? { 'sentry-trace': sentryTrace, baggage } : { 'sentry-trace': sentryTrace };
}
