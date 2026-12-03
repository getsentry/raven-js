import { expect, test } from '@playwright/test';
import { collectStreamedSpans } from '@sentry-internal/test-utils';
import { HTTP_TARGET } from '@sentry/conventions/attributes';

// The proxy and the render run in processes of their own, so Next.js hands the trace of the proxy over to the render in
// the `traceparent` and `tracestate` request headers.
function isProxySegment(span: {
  is_segment?: boolean;
  name: string;
  attributes: Record<string, { value: unknown }>;
}): boolean {
  return (
    !!span.is_segment &&
    span.name === 'middleware GET' &&
    span.attributes[HTTP_TARGET]?.value === '/api/endpoint-behind-proxy'
  );
}

test('continues the trace of the proxy in the render', async ({ request }) => {
  const spansPromise = collectStreamedSpans(
    'nextjs-16-adapter',
    spans =>
      spans.some(span => isProxySegment(span)) &&
      spans.some(span => span.is_segment && span.name === 'GET /api/endpoint-behind-proxy'),
  );

  const response = await request.get('/api/endpoint-behind-proxy');
  expect(await response.json()).toStrictEqual({ name: 'John Doe' });

  const spans = await spansPromise;
  const proxySegment = spans.find(span => isProxySegment(span))!;
  const renderSegment = spans.find(span => span.is_segment && span.name === 'GET /api/endpoint-behind-proxy')!;

  expect(proxySegment.attributes['next.span_type']?.value).toBe('Next.request');
  expect(proxySegment.parent_span_id).toBeUndefined();
  expect(renderSegment.trace_id).toBe(proxySegment.trace_id);
  expect(renderSegment.parent_span_id).toBe(proxySegment.span_id);
});

test('continues an incoming trace in both the proxy and the render', async ({ request }) => {
  const spansPromise = collectStreamedSpans(
    'nextjs-16-adapter',
    spans =>
      spans.some(span => isProxySegment(span)) &&
      spans.some(span => span.is_segment && span.name === 'GET /api/endpoint-behind-proxy'),
  );

  const response = await request.get('/api/endpoint-behind-proxy', {
    headers: {
      'sentry-trace': '12312012123120121231201212312012-1121201211212012-1',
      baggage: 'sentry-trace_id=12312012123120121231201212312012,sentry-sampled=true,sentry-sample_rate=1',
    },
  });
  expect(await response.json()).toStrictEqual({ name: 'John Doe' });

  const spans = await spansPromise;
  const proxySegment = spans.find(span => isProxySegment(span))!;
  const renderSegment = spans.find(span => span.is_segment && span.name === 'GET /api/endpoint-behind-proxy')!;

  for (const segment of [proxySegment, renderSegment]) {
    expect(segment.trace_id).toBe('12312012123120121231201212312012');
    expect(segment.parent_span_id).toBe('1121201211212012');
  }
});
