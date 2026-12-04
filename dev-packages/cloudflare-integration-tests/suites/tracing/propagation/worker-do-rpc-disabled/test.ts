import { URL_PATH } from '@sentry/conventions/attributes';
import { expect, it } from 'vitest';
import { createRunner } from '../../../../runner';
import { getSpanOp, getSpansFromEnvelope } from '../../../../spanUtils';

it('does not trace an RPC method call when rpcTracePropagationBindings is empty', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(envelope => {
      const segmentSpan = getSpansFromEnvelope(envelope).find(span => span.is_segment);

      expect(getSpanOp(segmentSpan!)).toBe('http.server');
      expect(segmentSpan?.attributes[URL_PATH]).toEqual({ type: 'string', value: '/rpc/hello' });
    })
    // Ordered: a `sayHello` span from the receiver would arrive here and fail this expectation.
    // Without the trailing Sentry argument the receiver never traces the call.
    .expect(envelope => {
      const segmentSpan = getSpansFromEnvelope(envelope).find(span => span.is_segment);

      expect(getSpanOp(segmentSpan!)).toBe('http.server');
      expect(segmentSpan?.attributes[URL_PATH]).toEqual({ type: 'string', value: '/sentinel' });
    })
    .start(signal);

  expect(await runner.makeRequest<string>('get', '/rpc/hello')).toBe('Hello, World!');
  expect(await runner.makeRequest<string>('get', '/sentinel')).toBe('Sentinel');

  await runner.completed();
});

// Regression test: workerd rejects a Proxy around a Durable Object stub as an RPC argument.
it('passes a Durable Object stub as an RPC argument', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .expect(envelope => {
      const segmentSpan = getSpansFromEnvelope(envelope).find(span => span.is_segment);
      expect(segmentSpan?.attributes[URL_PATH]).toEqual({ type: 'string', value: '/rpc/pass-stub' });
    })
    .start(signal);

  expect(await runner.makeRequest<string>('get', '/rpc/pass-stub')).toBe('Hello, stub!');

  await runner.completed();
});
