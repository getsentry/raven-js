import type { Event, SerializedStreamedSpanContainer } from '@sentry/core';
import { afterAll, describe, expect } from 'vitest';
import {
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_RESPONSE_FINISH_REASONS,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import {
  GEN_AI_REQUEST_STREAM_ATTRIBUTE,
  GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE,
} from '../../../../../packages/server-utils/src/ai/core/gen-ai-attributes';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';

describe('Anthropic integration', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  const EXPECTED_STREAM_EVENT_HANDLER_MESSAGE = {
    message: 'stream event from user-added event listener captured',
  };

  createEsmAndCjsTests(__dirname, 'scenario-with-response.mjs', 'instrument.mjs', (createRunner, test) => {
    test('preserves .withResponse() and .asResponse() for non-streaming and streaming', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(5);
            const nonStreamingSpans = spans.filter(
              span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_withresponse',
            );
            expect(nonStreamingSpans).toHaveLength(1);
            for (const span of nonStreamingSpans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
              expect(span.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
            }

            const streamingSpan = spans.find(
              span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream_withresponse',
            );
            expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(streamingSpan!.status).toBe('ok');
            expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);

            const rawResponseSpans = spans.filter(span => span.attributes[GEN_AI_RESPONSE_ID] === undefined);
            expect(rawResponseSpans).toHaveLength(3);
            for (const span of rawResponseSpans) {
              expect(span.name).toBe(`chat ${span.attributes[GEN_AI_REQUEST_MODEL].value}`);
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
              expect(span.attributes[GEN_AI_RESPONSE_MODEL]).toBeUndefined();
            }
            expect(rawResponseSpans.map(span => span.attributes[GEN_AI_REQUEST_MODEL].value)).toEqual([
              'claude-3-haiku-20240307',
              'claude-3-haiku-20240307',
              'claude-3-haiku-20240307',
            ]);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createRunner, test) => {
    test('creates anthropic related spans with genAI recording disabled', async () => {
      let receivedEvent: Event | undefined;
      let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

      const runner = createRunner().unordered();

      await runner
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            receivedSpans = container.items;
          },
        })
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({ event_id: expect.any(String), ...EXPECTED_STREAM_EVENT_HANDLER_MESSAGE });

      const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
      expect(spans).toHaveLength(3);
      const completionSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_mock123');
      expect(completionSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(completionSpan!.status).toBe('ok');

      const errorSpan = spans.find(span => span.name === 'chat error-model');
      expect(errorSpan!.status).toBe('error');

      const streamingSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream123');
      expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(streamingSpan!.status).toBe('ok');
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]?.value).toEqual(expect.any(Number));
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('creates anthropic related spans with genAI recording enabled', async () => {
      let receivedEvent: Event | undefined;
      let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

      const runner = createRunner().unordered();

      await runner
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            receivedSpans = container.items;
          },
        })
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({ event_id: expect.any(String), ...EXPECTED_STREAM_EVENT_HANDLER_MESSAGE });

      const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
      expect(spans).toHaveLength(3);
      const completionSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_mock123');
      expect(completionSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(completionSpan!.status).toBe('ok');
      expect(completionSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
      expect(completionSpan!.attributes[GEN_AI_REQUEST_MAX_TOKENS].value).toBe(100);
      expect(completionSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
      expect(completionSpan!.attributes[GEN_AI_REQUEST_TEMPERATURE].value).toBe(0.7);
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_MODEL].value).toBe('claude-3-haiku-20240307');
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_mock123');
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from Anthropic mock!');
      expect(completionSpan!.attributes[GEN_AI_INPUT_MESSAGES].value).toBe(
        '[{"role":"user","content":"What is the capital of France?"}]',
      );
      expect(completionSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
      expect(completionSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
      expect(completionSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
      expect(completionSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);
      expect(completionSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
      expect(completionSpan!.attributes[SENTRY_ORIGIN].value).toBe('auto.ai.anthropic');

      const errorSpan = spans.find(
        span => span.attributes[GEN_AI_INPUT_MESSAGES]?.value === '[{"role":"user","content":"This will fail"}]',
      );
      expect(errorSpan!.name).toBe('chat error-model');
      expect(errorSpan!.status).toBe('error');
      expect(errorSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('error-model');

      // TODO: messages.stream() should produce its own distinct gen_ai span, but it
      // currently does not (pre-existing bug). Once fixed, add an additional indexed span assertion.
      const streamingSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream123');
      expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(streamingSpan!.status).toBe('ok');
      expect(streamingSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
      expect(streamingSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
      expect(streamingSpan!.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE].value).toBe(true);
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from stream!');
      expect(streamingSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
      expect(streamingSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
      expect(streamingSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument-with-options.mjs', (createRunner, test) => {
    test('creates anthropic related spans with custom options', async () => {
      let receivedEvent: Event | undefined;
      let receivedSpans: SerializedStreamedSpanContainer['items'] = [];

      const runner = createRunner().unordered();

      await runner
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            receivedSpans = container.items;
          },
        })
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({ event_id: expect.any(String), ...EXPECTED_STREAM_EVENT_HANDLER_MESSAGE });

      const spans = receivedSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
      expect(spans).toHaveLength(3);
      const completionSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_mock123');
      expect(completionSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(completionSpan!.status).toBe('ok');
      expect(completionSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
      expect(completionSpan!.attributes[GEN_AI_INPUT_MESSAGES]).toBeDefined();
      expect(completionSpan!.attributes[GEN_AI_RESPONSE_TEXT]).toBeDefined();

      const errorSpan = spans.find(span => span.name === 'chat error-model');
      expect(errorSpan!.status).toBe('error');
      expect(errorSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');

      const streamingSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream123');
      expect(streamingSpan!.name).toBe('chat claude-3-haiku-20240307');
      expect(streamingSpan!.status).toBe('ok');
      expect(streamingSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream.mjs', 'instrument.mjs', (createRunner, test) => {
    test('streams produce spans with token usage and metadata (PII false)', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(3);
            const requestStreamSpans = spans.filter(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(requestStreamSpans).toHaveLength(2);
            for (const span of requestStreamSpans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_stream_1');
            }

            const detailedStreamSpan = requestStreamSpans.find(
              span => span.attributes[GEN_AI_RESPONSE_FINISH_REASONS]?.value === '["end_turn"]',
            );
            expect(detailedStreamSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(detailedStreamSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
            expect(detailedStreamSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(detailedStreamSpan!.attributes[GEN_AI_RESPONSE_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(detailedStreamSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(detailedStreamSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(detailedStreamSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);

            const messagesStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(messagesStreamSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(messagesStreamSpan!.status).toBe('ok');
            expect(messagesStreamSpan!.attributes[GEN_AI_PROVIDER_NAME].value).toBe('anthropic');
            expect(messagesStreamSpan!.attributes[GEN_AI_OPERATION_NAME].value).toBe('chat');
            expect(messagesStreamSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_MODEL].value).toBe('claude-3-haiku-20240307');
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_stream_1');
            expect(messagesStreamSpan!.attributes[GEN_AI_USAGE_INPUT_TOKENS].value).toBe(10);
            expect(messagesStreamSpan!.attributes[GEN_AI_USAGE_OUTPUT_TOKENS].value).toBe(15);
            expect(messagesStreamSpan!.attributes[GEN_AI_USAGE_TOTAL_TOKENS].value).toBe(25);
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('streams record response text when PII true', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(3);
            const requestStreamSpans = spans.filter(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(requestStreamSpans).toHaveLength(2);
            for (const span of requestStreamSpans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
              expect(span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from stream!');
            }

            const messagesStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(messagesStreamSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(messagesStreamSpan!.status).toBe('ok');
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(messagesStreamSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('Hello from stream!');
          },
        })
        .start()
        .completed();
    });
  });

  // Instrumenting the client must not hide its own methods from an outer wrapper (e.g. another
  // library instrumenting the same client). `messages.stream()` delegates to `create` through
  // `this`, so if our instrumentation rebinds `this` away from the client, that internal call is
  // never observed by the wrapper. Regression test for the deep-proxy `this` rebinding.
  createEsmAndCjsTests(__dirname, 'scenario-outer-wrapper.mjs', 'instrument.mjs', (createRunner, test) => {
    test('does not hide the client methods from an outer wrapper when stream() delegates internally', async () => {
      await createRunner()
        .expect({ event: { message: 'third-party wrapper observed messages.create' } })
        .start()
        .completed();
    });
  });

  // The stream dedup must only suppress the helper's own internal `create` delegation, not a
  // separate `create` a user makes from a stream event handler (which runs while the streaming
  // helper span is still the active span). Regression test for over-suppression.
  createEsmAndCjsTests(__dirname, 'scenario-stream-nested-create.mjs', 'instrument.mjs', (createRunner, test) => {
    test('traces a create() invoked from a stream event handler (dedup does not over-suppress)', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            const nestedSpan = spans.find(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_nested');
            expect(nestedSpan.attributes[SENTRY_OP].value).toBe('gen_ai.chat');

            // The helper's own internal `create` delegation must be deduped: exactly one span
            // for the streamed response, not a duplicate child span.
            const streamingSpans = spans.filter(span => span.attributes[GEN_AI_RESPONSE_ID]?.value === 'msg_stream_1');
            expect(streamingSpans).toHaveLength(1);
          },
        })
        .start()
        .completed();
    });
  });

  // Non-streaming tool calls + available tools (PII true)
  createEsmAndCjsTests(__dirname, 'scenario-tools.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('non-streaming sets available tools and tool calls with PII', async () => {
      const EXPECTED_TOOLS_JSON =
        '[{"name":"weather","description":"Get the weather by city","input_schema":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}]';
      const EXPECTED_TOOL_CALLS_JSON =
        '[{"type":"tool_use","id":"tool_weather_1","name":"weather","input":{"city":"Paris"}}]';
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(1);
            const [firstSpan] = spans;

            // [0] messages.create with tools — available tools + tool calls recorded with PII
            expect(firstSpan!.name).toBe('chat claude-3-haiku-20240307');
            expect(firstSpan!.status).toBe('ok');
            expect(firstSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
            expect(firstSpan!.attributes[GEN_AI_TOOL_DEFINITIONS].value).toBe(EXPECTED_TOOLS_JSON);
            expect(firstSpan!.attributes[GEN_AI_RESPONSE_TOOL_CALLS].value).toBe(EXPECTED_TOOL_CALLS_JSON);
          },
        })
        .start()
        .completed();
    });
  });

  // Streaming tool calls + available tools (PII true)
  createEsmAndCjsTests(__dirname, 'scenario-stream-tools.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('streaming sets available tools and tool calls with PII', async () => {
      const EXPECTED_TOOLS_JSON =
        '[{"name":"weather","description":"Get weather","input_schema":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}]';
      const EXPECTED_TOOL_CALLS_JSON =
        '[{"type":"tool_use","id":"tool_weather_2","name":"weather","input":{"city":"Paris"}}]';
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(2);
            for (const span of spans) {
              expect(span.name).toBe('chat claude-3-haiku-20240307');
              expect(span.status).toBe('ok');
              expect(span.attributes[SENTRY_OP].value).toBe('gen_ai.chat');
              expect(span.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
              expect(span.attributes[GEN_AI_RESPONSE_FINISH_REASONS].value).toBe('["tool_use"]');
              expect(span.attributes[GEN_AI_TOOL_DEFINITIONS].value).toBe(EXPECTED_TOOLS_JSON);
              expect(span.attributes[GEN_AI_RESPONSE_TOOL_CALLS].value).toBe(EXPECTED_TOOL_CALLS_JSON);
            }

            // messages.create({ stream: true }) carries the request stream param; messages.stream() does not.
            const createStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(createStreamSpan).toBeDefined();
            const messagesStreamSpan = spans.find(
              span => span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(messagesStreamSpan).toBeDefined();
          },
        })
        .start()
        .completed();
    });
  });

  // Additional error scenarios - Streaming errors
  createEsmAndCjsTests(__dirname, 'scenario-stream-errors.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('handles streaming errors correctly', async () => {
      await createRunner()
        // Stream errors surface via the MessageStream `error` event; attaching that listener stops it
        // being raised as an unhandled rejection, so the instrumentation captures it. This test only
        // asserts the spans.
        .ignore('event')
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(4);
            const createInitErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-init' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(createInitErrorSpan!.name).toBe('chat error-stream-init');
            expect(createInitErrorSpan!.status).toBe('error');

            const streamInitErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-init' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(streamInitErrorSpan!.name).toBe('chat error-stream-init');
            expect(streamInitErrorSpan!.status).toBe('error');

            const createMidwayErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-midway' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE]?.value === true,
            );
            expect(createMidwayErrorSpan!.name).toBe('chat error-stream-midway');
            expect(createMidwayErrorSpan!.status).toBe('error');
            expect(createMidwayErrorSpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(createMidwayErrorSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('This stream will ');

            const streamMidwayErrorSpan = spans.find(
              span =>
                span.attributes[GEN_AI_REQUEST_MODEL]?.value === 'error-stream-midway' &&
                span.attributes[GEN_AI_REQUEST_STREAM_ATTRIBUTE] === undefined,
            );
            expect(streamMidwayErrorSpan!.name).toBe('chat error-stream-midway');
            expect(streamMidwayErrorSpan!.status).toBe('error');
            expect(streamMidwayErrorSpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('This stream will ');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-stream-abort.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('sends messages.stream() spans that were aborted', async () => {
      await createRunner()
        .ignore('event')
        .expect({
          span: container => {
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(2);

            // `cancelled` is sent as `ok` under span streaming.
            const beforeResponseSpan = spans.find(span => span.name === 'chat abort-before-response');
            expect(beforeResponseSpan!.status).toBe('ok');

            const midwaySpan = spans.find(span => span.name === 'chat abort-midway');
            expect(midwaySpan!.status).toBe('ok');
            expect(midwaySpan!.attributes[GEN_AI_RESPONSE_STREAMING].value).toBe(true);
            expect(midwaySpan!.attributes[GEN_AI_RESPONSE_ID].value).toBe('msg_abort_midway_1');
            expect(midwaySpan!.attributes[GEN_AI_RESPONSE_TEXT].value).toBe('This stream will ');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-errors.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('handles tool errors correctly', async () => {
      await createRunner()
        .expect({
          span: container => {
            expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(2);
            const invalidFormatSpan = spans.find(span => span.name === 'chat invalid-format');
            expect(invalidFormatSpan!.status).toBe('error');
            expect(invalidFormatSpan!.attributes[GEN_AI_REQUEST_MODEL].value).toBe('invalid-format');
            expect(invalidFormatSpan!.attributes[SENTRY_OP].value).toBe('gen_ai.chat');

            const toolSuccessSpan = spans.find(span => span.name === 'chat claude-3-haiku-20240307');
            expect(toolSuccessSpan!.status).toBe('ok');
            expect(toolSuccessSpan!.attributes[GEN_AI_RESPONSE_TOOL_CALLS].value).toContain('tool_ok_1');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario-system-instructions.mjs',
    'instrument-with-pii.mjs',
    (createRunner, test) => {
      test('extracts system instructions from messages', async () => {
        const expectedInstructions = JSON.stringify([{ type: 'text', content: 'You are a helpful assistant' }]);
        await createRunner()
          .expect({
            span: container => {
              expect(container.items.find(span => span.is_segment && span.name === 'main')).toBeDefined();
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
              );
              expect(spans).toHaveLength(1);
              const [firstSpan] = spans;

              // [0] messages.create — system instructions extracted into dedicated attribute
              expect(firstSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS].value).toBe(expectedInstructions);
              expect(firstSpan!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE].value).toBe('1fa16d785de02ece');
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmAndCjsTests(__dirname, 'scenario-system-instructions.mjs', 'instrument.mjs', (createRunner, test) => {
    test('hashes system instructions when inputs are not recorded', async () => {
      await createRunner()
        .expect({
          span: container => {
            const [span] = container.items.filter(
              span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
            );
            expect(span!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]).toBeUndefined();
            expect(span!.attributes[GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE].value).toBe('1fa16d785de02ece');
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-response-error.mjs', 'instrument.mjs', (createRunner, test) => {
    test('captures error-shaped responses returned as data', async () => {
      let receivedEvent: Event | undefined;

      await createRunner()
        // The API returns the error as data on a 200 response, never as a thrown error to the caller,
        // so the instrumentation intentionally captures it as an event.
        .unordered()
        .expect({
          event: event => {
            receivedEvent = event;
          },
        })
        .expect({
          span: container => {
            const segment = container.items.find(span => span.is_segment && span.name === 'main');
            expect(segment).toBeDefined();
          },
        })
        .start()
        .completed();

      expect(receivedEvent).toMatchObject({
        event_id: expect.any(String),
        exception: {
          values: [
            {
              value: 'Overloaded',
              mechanism: { type: 'auto.ai.anthropic.anthropic_error', handled: false },
            },
          ],
        },
      });
    });
  });

  createEsmAndCjsTests(__dirname, 'scenario-abort.mjs', 'instrument.mjs', (createRunner, test) => {
    test('ends a call the caller aborts as cancelled, but a timeout as an error', async () => {
      await createRunner()
        .unordered()
        .expect({
          span: container => {
            const spans = container.items.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic');
            expect(spans).toHaveLength(6);
            const statusByModel = Object.fromEntries(
              spans.map(span => [span.attributes[GEN_AI_REQUEST_MODEL]?.value, span.status]),
            );
            // Span streaming sends `cancelled` as `ok`.
            expect(statusByModel).toEqual({
              'abort-before-stream': 'ok',
              'abort-non-streaming': 'ok',
              'timeout-before-stream': 'error',
              'timeout-non-streaming': 'error',
              'stream-helper-abort': 'ok',
              'stream-helper-signal-timeout': 'error',
            });
          },
        })
        .start()
        .completed();
    });
  });

  createEsmAndCjsTests(
    __dirname,
    'scenario-recording-functions.mjs',
    'instrument-with-recording-functions.mjs',
    (createRunner, test) => {
      test('decides content recording per call when the options are functions', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
              );
              const recordedById = Object.fromEntries(
                spans.map(span => [
                  span.attributes[GEN_AI_RESPONSE_ID]?.value,
                  {
                    inputs: GEN_AI_INPUT_MESSAGES in span.attributes,
                    outputs: GEN_AI_RESPONSE_TEXT in span.attributes,
                  },
                ]),
              );
              expect(recordedById).toEqual({
                msg_public: { inputs: true, outputs: true },
                msg_private: { inputs: false, outputs: false },
                'msg_public-stream': { inputs: true, outputs: false },
              });
            },
          })
          .start()
          .completed();
      });
    },
  );

  createEsmAndCjsTests(
    __dirname,
    'scenario-recording-functions.mjs',
    'instrument-with-span-hooks.mjs',
    (createRunner, test) => {
      test('runs the span hooks at start in the caller context and at end with the response', async () => {
        await createRunner()
          .expect({
            span: container => {
              const spans = container.items.filter(
                span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.anthropic',
              );
              const hooksByKey = Object.fromEntries(
                spans.map(span => [
                  span.attributes[GEN_AI_RESPONSE_ID]?.value,
                  [span.attributes['test.start']?.value, span.attributes['test.end']?.value],
                ]),
              );
              expect(hooksByKey).toEqual({
                msg_public: ['public:public', 'msg_public'],
                msg_private: ['private:private', 'msg_private'],
                // A `stream: true` call has no single response object, and its tag changes only after the call started.
                'msg_public-stream': ['public:private', 'no response'],
              });
            },
          })
          .start()
          .completed();
      });
    },
  );
});
