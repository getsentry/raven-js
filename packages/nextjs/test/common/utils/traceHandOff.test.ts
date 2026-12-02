import { describe, expect, it } from 'vitest';
import { createTraceHandOff, extractTraceHandOff } from '../../../src/common/utils/traceHandOff';

const TRACE_ID = '12312012123120121231201212312012';
const SPAN_ID = '1121201211212012';
const SENTRY_TRACE = `${TRACE_ID}-${SPAN_ID}-1`;
const BAGGAGE = `sentry-trace_id=${TRACE_ID},sentry-public_key=public,sentry-sample_rate=1,sentry-sampled=true,sentry-transaction=GET%20%2Fa%2Cb%3Dc`;

describe('createTraceHandOff', () => {
  it('creates a traceparent and a tracestate that carries the span ID and the dynamic sampling context', () => {
    expect(createTraceHandOff(SENTRY_TRACE, BAGGAGE)).toEqual({
      traceparent: `00-${TRACE_ID}-${SPAN_ID}-01`,
      tracestate: `sentry-nextjs=span_id:${SPAN_ID};public_key:public;sample_rate:1;sampled:true;transaction:GET%20%2Fa%2Cb%3Dc`,
    });
  });

  it('marks an unsampled trace', () => {
    expect(createTraceHandOff(`${TRACE_ID}-${SPAN_ID}-0`, undefined)).toEqual({
      traceparent: `00-${TRACE_ID}-${SPAN_ID}-00`,
      tracestate: `sentry-nextjs=span_id:${SPAN_ID}`,
    });
  });

  it('drops the transaction, the release and the environment first when the tracestate value would be too long', () => {
    const baggage = `${BAGGAGE},sentry-org_id=1,sentry-transaction=${'t'.repeat(100)},sentry-release=${'r'.repeat(250)}`;
    const tracestate = createTraceHandOff(SENTRY_TRACE, baggage)!.tracestate;

    expect(tracestate.length - 'sentry-nextjs='.length).toBeLessThanOrEqual(256);
    expect(tracestate).toContain('org_id:1');
    expect(tracestate).not.toContain('transaction:');
    expect(tracestate).not.toContain('release:');
  });

  it('leaves the dynamic sampling context out when the tracestate value would still be too long', () => {
    const baggage = `${BAGGAGE},sentry-org_id=${'1'.repeat(300)}`;
    expect(createTraceHandOff(SENTRY_TRACE, baggage)?.tracestate).toBe(`sentry-nextjs=span_id:${SPAN_ID}`);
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

  it('restores only the sentry-trace of a hand-off without a dynamic sampling context', () => {
    const { traceparent, tracestate } = createTraceHandOff(SENTRY_TRACE, undefined)!;
    expect(extractTraceHandOff(traceparent, tracestate)).toEqual({ 'sentry-trace': SENTRY_TRACE });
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
    expect(extractTraceHandOff(`00-${TRACE_ID}-${SPAN_ID}-01`, `sentry-nextjs=span_id:${SPAN_ID};a:%E0%A4%A`)).toBe(
      undefined,
    );
  });
});
