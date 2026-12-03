import { describe, expect, it } from 'vitest';
import { createTraceHandOff, extractTraceHandOff } from '../../../src/common/utils/traceHandOff';

const TRACE_ID = '12312012123120121231201212312012';
const SPAN_ID = '1121201211212012';
const SENTRY_TRACE = `${TRACE_ID}-${SPAN_ID}-1`;
const BAGGAGE = `sentry-trace_id=${TRACE_ID},sentry-public_key=public,sentry-sample_rate=1,sentry-sampled=true,sentry-transaction=GET%20%2Fa%2Cb%3Dc`;
// A trace of a browser with Replay, longer than a single entry.
const LONG_BAGGAGE = [
  `sentry-trace_id=${TRACE_ID}`,
  `sentry-public_key=${'a'.repeat(32)}`,
  'sentry-org_id=447951',
  'sentry-environment=production',
  `sentry-release=${'f'.repeat(40)}`,
  'sentry-sample_rate=1',
  'sentry-sampled=true',
  'sentry-sample_rand=0.8723648172364817',
  'sentry-transaction=%2Fblog%2F%5Bslug%5D',
  `sentry-replay_id=${'b'.repeat(32)}`,
].join(',');

function getEntries(tracestate: string): Array<[string, string]> {
  return tracestate.split(',').map(member => {
    const [key, value] = member.split(/=(.*)/s);
    return [key!, value!];
  });
}

describe('createTraceHandOff', () => {
  it('creates a traceparent and a tracestate that carries the span ID and the dynamic sampling context', () => {
    expect(createTraceHandOff(SENTRY_TRACE, BAGGAGE)).toEqual({
      traceparent: `00-${TRACE_ID}-${SPAN_ID}-01`,
      tracestate: `sentry-nextjs=chunks:1;span_id:${SPAN_ID};public_key:public;sample_rate:1;sampled:true;transaction:GET%20%2Fa%2Cb%3Dc`,
    });
  });

  it('marks an unsampled trace', () => {
    expect(createTraceHandOff(`${TRACE_ID}-${SPAN_ID}-0`, undefined)).toEqual({
      traceparent: `00-${TRACE_ID}-${SPAN_ID}-00`,
      tracestate: `sentry-nextjs=chunks:1;span_id:${SPAN_ID}`,
    });
  });

  it('splits a long dynamic sampling context into entries of at most 128 characters, key included', () => {
    const entries = getEntries(createTraceHandOff(SENTRY_TRACE, LONG_BAGGAGE)!.tracestate);

    expect(entries.map(([key]) => key)).toEqual(['sentry-nextjs', 'sentry-nextjs-1', 'sentry-nextjs-2']);
    for (const [key, value] of entries) {
      expect(`${key}=${value}`.length).toBeLessThanOrEqual(128);
      expect(value).toMatch(/^[\x21-\x2b\x2d-\x3c\x3e-\x7e]+$/);
    }
    expect(entries[0]![1]).toMatch(new RegExp(`^chunks:3;span_id:${SPAN_ID};`));
  });

  it('leaves the dynamic sampling context out when it would need more than 9 entries', () => {
    const baggage = `${BAGGAGE},sentry-release=${'r'.repeat(1200)}`;
    expect(createTraceHandOff(SENTRY_TRACE, baggage)?.tracestate).toBe(`sentry-nextjs=chunks:1;span_id:${SPAN_ID}`);
  });

  it('creates nothing without a sentry-trace', () => {
    expect(createTraceHandOff(undefined, BAGGAGE)).toBeUndefined();
  });
});

describe('extractTraceHandOff', () => {
  it('restores the sentry-trace and the baggage of a hand-off', () => {
    const { traceparent, tracestate } = createTraceHandOff(SENTRY_TRACE, BAGGAGE)!;
    expect(extractTraceHandOff(traceparent, `vendor=value,${tracestate}`)).toEqual({
      'sentry-trace': SENTRY_TRACE,
      baggage: BAGGAGE,
    });
  });

  it('restores the whole dynamic sampling context of a hand-off split into several entries', () => {
    const { traceparent, tracestate } = createTraceHandOff(SENTRY_TRACE, LONG_BAGGAGE)!;
    const reversed = tracestate.split(',').reverse().join(',');
    expect(extractTraceHandOff(traceparent, `vendor=value,${reversed}`)).toEqual({
      'sentry-trace': SENTRY_TRACE,
      baggage: LONG_BAGGAGE,
    });
  });

  it('restores only the sentry-trace when an entry of the hand-off is missing', () => {
    const { traceparent, tracestate } = createTraceHandOff(SENTRY_TRACE, LONG_BAGGAGE)!;
    const withoutLastEntry = tracestate.split(',').slice(0, -1).join(',');
    expect(extractTraceHandOff(traceparent, withoutLastEntry)).toEqual({ 'sentry-trace': SENTRY_TRACE });
  });

  it('restores only the sentry-trace of a hand-off without a dynamic sampling context', () => {
    const { traceparent, tracestate } = createTraceHandOff(SENTRY_TRACE, undefined)!;
    expect(extractTraceHandOff(traceparent, tracestate)).toEqual({ 'sentry-trace': SENTRY_TRACE });
  });

  it('continues the hand-off next to the sentry-trace the proxy received', () => {
    const { traceparent, tracestate } = createTraceHandOff(SENTRY_TRACE, BAGGAGE, '3333333333333333')!;
    expect(tracestate).toMatch(new RegExp(`^sentry-nextjs=chunks:\\d;span_id:${SPAN_ID};parent:3333333333333333;`));
    expect(extractTraceHandOff(traceparent, tracestate, `${TRACE_ID}-3333333333333333-1`)).toEqual({
      'sentry-trace': SENTRY_TRACE,
      baggage: BAGGAGE,
    });
  });

  it('ignores the hand-off next to a newer sentry-trace', () => {
    const { traceparent, tracestate } = createTraceHandOff(SENTRY_TRACE, BAGGAGE, '3333333333333333')!;
    expect(extractTraceHandOff(traceparent, tracestate, `${TRACE_ID}-4444444444444444-1`)).toBeUndefined();

    const withoutParent = createTraceHandOff(SENTRY_TRACE, BAGGAGE)!;
    expect(
      extractTraceHandOff(withoutParent.traceparent, withoutParent.tracestate, `${TRACE_ID}-4444444444444444-1`),
    ).toBeUndefined();
  });

  it('ignores a traceparent without the tracestate entry of a hand-off', () => {
    expect(extractTraceHandOff(`00-${TRACE_ID}-${SPAN_ID}-01`, 'vendor=value')).toBeUndefined();
    expect(extractTraceHandOff(`00-${TRACE_ID}-${SPAN_ID}-01`, undefined)).toBeUndefined();
  });

  it('ignores a traceparent of another span than the one of the hand-off', () => {
    const { tracestate } = createTraceHandOff(SENTRY_TRACE, BAGGAGE)!;
    expect(extractTraceHandOff(`00-${TRACE_ID}-2222222222222222-01`, tracestate)).toBeUndefined();
  });

  it('ignores a malformed tracestate entry', () => {
    expect(
      extractTraceHandOff(`00-${TRACE_ID}-${SPAN_ID}-01`, `sentry-nextjs=chunks:1;span_id:${SPAN_ID};a:%E0%A4%A`),
    ).toBe(undefined);
  });
});
