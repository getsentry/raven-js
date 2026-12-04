import { expect, it } from 'vitest';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_SDK_NAME,
  SENTRY_SDK_VERSION,
  SENTRY_SEGMENT_ID,
  SENTRY_SEGMENT_NAME,
  SENTRY_TRACE_LIFECYCLE,
  SENTRY_ENVIRONMENT,
} from '@sentry/conventions/attributes';
import { SDK_VERSION } from '@sentry/core';
import { createRunner } from '../../../runner';
import { getSpanOp, getSpansFromEnvelope } from '../../../spanUtils';

// This test runs the `@anthropic-ai/sdk` on the Workers runtime (with a
// canned fetch) to verify the instrumentation works end-to-end on Cloudflare,
// not just against a hand-written mock client.

it('traces a basic message creation request with the anthropic SDK', async ({ signal }) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .expect(envelope => {
      const spans = getSpansFromEnvelope(envelope);
      const segmentSpan = spans.find(span => span.is_segment);
      expect(segmentSpan?.name).toBe('GET /');

      const genAiSpans = spans.filter(span => getSpanOp(span)?.startsWith('gen_ai.'));
      expect(genAiSpans).toHaveLength(1);

      expect(genAiSpans[0]).toEqual({
        trace_id: expect.any(String),
        span_id: expect.any(String),
        parent_span_id: expect.any(String),
        name: 'chat claude-3-haiku-20240307',
        start_timestamp: expect.any(Number),
        end_timestamp: expect.any(Number),
        status: 'ok',
        is_segment: false,
        attributes: {
          'sentry.origin': { value: 'auto.ai.anthropic', type: 'string' },
          'sentry.op': { value: 'gen_ai.chat', type: 'string' },
          [GEN_AI_PROVIDER_NAME]: { value: 'anthropic', type: 'string' },
          [GEN_AI_OPERATION_NAME]: { value: 'chat', type: 'string' },
          [GEN_AI_REQUEST_MODEL]: { value: 'claude-3-haiku-20240307', type: 'string' },
          [GEN_AI_REQUEST_TEMPERATURE]: { value: 0.7, type: 'double' },
          [GEN_AI_REQUEST_MAX_TOKENS]: { value: 100, type: 'integer' },
          // collect only LLM input
          'gen_ai.input.messages.hash': { value: '6665023000e30ce9', type: 'string' },
          [GEN_AI_INPUT_MESSAGES]: {
            value: '[{"role":"user","content":"What is the capital of France?"}]',
            type: 'string',
          },
          [GEN_AI_RESPONSE_TEXT]: { value: 'Hello from Anthropic!', type: 'string' },
          [GEN_AI_RESPONSE_ID]: { value: 'msg_mock123', type: 'string' },
          [GEN_AI_RESPONSE_MODEL]: { value: 'claude-3-haiku-20240307', type: 'string' },
          [GEN_AI_USAGE_INPUT_TOKENS]: { value: 10, type: 'integer' },
          [GEN_AI_USAGE_OUTPUT_TOKENS]: { value: 15, type: 'integer' },
          [GEN_AI_USAGE_TOTAL_TOKENS]: { value: 25, type: 'integer' },
          'sentry.is_localhost': { value: true, type: 'boolean' },
          [SENTRY_TRACE_LIFECYCLE]: { value: 'stream', type: 'string' },
          [SENTRY_SEGMENT_NAME]: { value: segmentSpan!.name, type: 'string' },
          [SENTRY_SEGMENT_ID]: { value: segmentSpan!.span_id, type: 'string' },
          [SENTRY_SDK_NAME]: { value: 'sentry.javascript.cloudflare', type: 'string' },
          [SENTRY_SDK_VERSION]: { value: SDK_VERSION, type: 'string' },
          [SENTRY_ENVIRONMENT]: { value: 'production', type: 'string' },
        },
      });
    })
    .start(signal);
  await runner.makeRequest('get', '/');
  await runner.completed();
});
