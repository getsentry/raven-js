import { GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { describe, expect, it } from 'vitest';
import { instrumentAsyncIterableStream as instrumentAnthropicStream } from '../../../../src/ai/anthropic-ai/streaming';
import { instrumentStream as instrumentGoogleStream } from '../../../../src/ai/google-genai/streaming';
import { instrumentEventStream as instrumentMistralStream } from '../../../../src/ai/mistral/streaming';
import { instrumentStream as instrumentOpenAiStream } from '../../../../src/ai/openai/streaming';
import { observePiAiFirstChunk } from '../../../../src/ai/pi-ai/chat';
import { instrumentWorkersAiStream } from '../../../../src/ai/workers-ai/streaming';
import { tapModelCallStream } from '../../../../src/integrations/vercel-ai/util';

function createMockSpan(): { span: Span; attributes: Record<string, unknown> } {
  const attributes: Record<string, unknown> = {};
  const span = {
    isRecording: () => true,
    spanContext: () => ({ traceId: '0', spanId: '0', traceFlags: 0 }),
    setAttribute: (key: string, value: unknown) => {
      attributes[key] = value;
    },
    setAttributes: (values: Record<string, unknown>) => Object.assign(attributes, values),
    setStatus: () => {},
    end: () => {},
  } as unknown as Span;
  return { span, attributes };
}

async function* iterate<T>(events: T[]): AsyncGenerator<T> {
  yield* events;
}

async function drain(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of stream) {
    void _;
  }
}

function readableFrom<T>(events: T[]): ReadableStream<T> {
  return new ReadableStream<T>({
    start(controller) {
      events.forEach(event => controller.enqueue(event));
      controller.close();
    },
  });
}

const chatChunk = (choice: Record<string, unknown>, extra?: Record<string, unknown>): Record<string, unknown> => ({
  object: 'chat.completion.chunk',
  id: 'chatcmpl-1',
  model: 'gpt-4o-mini',
  choices: [{ index: 0, ...choice }],
  ...extra,
});

const providers: Array<{
  name: string;
  metadata: unknown[];
  toolCall: unknown;
  run: (span: Span, events: unknown[]) => Promise<void>;
}> = [
  {
    name: 'openai chat',
    metadata: [
      chatChunk({ delta: { role: 'assistant', content: '' } }),
      chatChunk({ delta: {}, finish_reason: 'stop' }),
      { ...chatChunk({}), choices: [], usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 } },
    ],
    toolCall: chatChunk({
      delta: { content: null, tool_calls: [{ index: 0, id: 'call_1', function: { name: 'get_weather' } }] },
    }),
    run: (span, events) => drain(instrumentOpenAiStream(iterate(events), span, false)),
  },
  {
    name: 'openai responses',
    metadata: [
      { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } },
      { type: 'response.in_progress', response: { id: 'resp_1', status: 'in_progress' } },
      { type: 'response.completed', response: { id: 'resp_1', status: 'completed' } },
    ],
    toolCall: { type: 'response.output_item.added', item: { type: 'function_call', name: 'get_weather' } },
    run: (span, events) => drain(instrumentOpenAiStream(iterate(events), span, false)),
  },
  {
    name: 'anthropic',
    metadata: [
      { type: 'message_start', message: { id: 'msg_1', model: 'claude', usage: { input_tokens: 5 } } },
      { type: 'ping' },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 0 } },
    ],
    toolCall: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'get_weather' } },
    run: (span, events) => drain(instrumentAnthropicStream(iterate(events as never[]), span, false)),
  },
  {
    name: 'google',
    metadata: [
      { responseId: 'resp_1', candidates: [{ content: { role: 'model', parts: [] } }] },
      { candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 5, totalTokenCount: 5 } },
    ],
    toolCall: { candidates: [{ content: { parts: [{ functionCall: { name: 'get_weather', args: {} } }] } }] },
    run: (span, events) => drain(instrumentGoogleStream(iterate(events as never[]), span, false)),
  },
  {
    name: 'mistral',
    metadata: [
      { data: { id: 'cmpl_1', choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] } },
      { data: { choices: [{ index: 0, delta: {}, finishReason: 'stop' }], usage: { promptTokens: 5 } } },
    ],
    toolCall: {
      data: { choices: [{ index: 0, delta: { toolCalls: [{ index: 0, function: { name: 'get_weather' } }] } }] },
    },
    run: async (span, events) => {
      const stream = iterate(events);
      instrumentMistralStream(stream, span, false);
      await drain(stream);
    },
  },
  {
    name: 'workers-ai',
    metadata: [
      'data: {"choices":[{"delta":{"role":"assistant","content":""}}]}\n\n',
      'data: {"response":"","usage":{"prompt_tokens":5}}\n\n',
      'data: [DONE]\n\n',
    ],
    toolCall: 'data: {"tool_calls":[{"name":"get_weather","arguments":{}}]}\n\n',
    run: async (span, events) => {
      const bytes = (events as string[]).map(line => new TextEncoder().encode(line));
      await new Response(instrumentWorkersAiStream(readableFrom(bytes), span, false)).text();
    },
  },
  {
    name: 'vercel-ai',
    metadata: [
      { type: 'stream-start' },
      { type: 'response-metadata', id: 'resp_1' },
      { type: 'text-start', id: '0' },
      { type: 'finish', finishReason: 'stop' },
    ],
    toolCall: { type: 'tool-input-start', id: 'call_1', toolName: 'get_weather' },
    run: async (span, events) => {
      const reader = tapModelCallStream(
        span,
        readableFrom(events),
        () => {},
        () => {},
      ).getReader();
      while (!(await reader.read()).done);
    },
  },
  {
    name: 'pi-ai',
    metadata: [{ type: 'start' }, { type: 'text_start' }, { type: 'text_end', content: '' }, { type: 'done' }],
    toolCall: { type: 'toolcall_start' },
    run: async (span, events) => {
      const stream = { push: (_event: unknown) => {} };
      observePiAiFirstChunk(span, stream);
      events.forEach(event => stream.push(event));
    },
  },
];

describe.each(providers)('gen_ai.response.time_to_first_chunk ($name)', ({ metadata, toolCall, run }) => {
  it('is not set when the stream carries no output', async () => {
    const { span, attributes } = createMockSpan();
    await run(span, metadata);
    expect(attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]).toBeUndefined();
  });

  it('is set by a tool call that follows metadata-only events', async () => {
    const { span, attributes } = createMockSpan();
    await run(span, [...metadata, toolCall]);
    expect(attributes[GEN_AI_RESPONSE_TIME_TO_FIRST_CHUNK]).toEqual(expect.any(Number));
  });
});
