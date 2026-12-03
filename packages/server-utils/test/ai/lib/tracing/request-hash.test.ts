import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMainCarrier, setCurrentClient, spanToStaticSpanJSON } from '@sentry/core';
import type { Span } from '@sentry/core';
import { instrumentAnthropicAiClient } from '../../../../src/ai/anthropic-ai';
import {
  GEN_AI_INPUT_MESSAGES_HASH_ATTRIBUTE,
  GEN_AI_INPUT_MESSAGES_PREFIX_HASH_ATTRIBUTE,
  GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE,
  GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE,
} from '../../../../src/ai/core/gen-ai-attributes';
import { setGenAiRequestHashFunction } from '../../../../src/ai/core/request-hash';
import { sha256Hex } from '../../../../src/ai/core/sha256';
import { instrumentOpenAiClient } from '../../../../src/ai/openai';
import { getDefaultTestClientOptions, TestClient } from '../../../mocks/client';

// The tool and system prompt of the examples in the sentry-conventions attribute definitions.
const WEATHER_TOOL = {
  name: 'get_weather',
  description: 'Get the weather for a location',
  input_schema: { type: 'object', properties: { location: { type: 'string' } }, required: ['location'] },
};
const SYSTEM_PROMPT = 'You are a helpful assistant.';

const OPENAI_FUNCTION = {
  name: 'get_current_weather',
  description: 'Get the current weather in a given location',
  parameters: {
    type: 'object',
    properties: { location: { type: 'string', description: 'The city and state, e.g. San Francisco, CA' } },
    required: ['location'],
  },
};

const nodeSha256Hex = (input: string): string => createHash('sha256').update(input).digest('hex');

describe('sha256Hex', () => {
  it.each([0, 1, 55, 56, 63, 64, 65, 1000])('matches node:crypto for %i bytes', length => {
    const input = 'a'.repeat(length);
    expect(sha256Hex(input)).toBe(nodeSha256Hex(input));
  });

  it('hashes the UTF-8 bytes of the input', () => {
    const input = 'Tu es un assistant serviable. 👋';
    expect(sha256Hex(input)).toBe(createHash('sha256').update(input, 'utf8').digest('hex'));
  });
});

// The runtime SDKs set `node:crypto` where it exists and the plain-JS hash elsewhere. Both must give the same values.
describe.each([
  ['node:crypto', nodeSha256Hex],
  ['plain JS', sha256Hex],
])('gen_ai request hash attributes with %s', (_name, sha256) => {
  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
    setGenAiRequestHashFunction(sha256);
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  function setupClient(): Span[] {
    const client = new TestClient(
      getDefaultTestClientOptions({ dsn: 'https://public@dsn.ingest.sentry.io/1337', tracesSampleRate: 1 }),
    );
    setCurrentClient(client);
    client.init();

    const endedSpans: Span[] = [];
    client.on('spanEnd', span => endedSpans.push(span));
    return endedSpans;
  }

  function hashes(span: Span | undefined): Record<string, unknown> {
    const data = span ? spanToStaticSpanJSON(span).data : {};
    return {
      tools: data[GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE],
      system: data[GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE],
    };
  }

  function messageHashes(span: Span | undefined): Record<string, unknown> {
    const data = span ? spanToStaticSpanJSON(span).data : {};
    return {
      messages: data[GEN_AI_INPUT_MESSAGES_HASH_ATTRIBUTE],
      prefix: data[GEN_AI_INPUT_MESSAGES_PREFIX_HASH_ATTRIBUTE],
    };
  }

  it.each([true, false])('hashes Anthropic tools and system prompts with recordInputs: %s', async recordInputs => {
    const endedSpans = setupClient();
    const anthropic = instrumentAnthropicAiClient(
      { messages: { create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }) } },
      { recordInputs },
    );
    const messages = [{ role: 'user', content: 'Hello' }];

    await anthropic.messages.create({ model: 'claude', messages, system: SYSTEM_PROMPT, tools: [WEATHER_TOOL] });
    // The hashes cover the JSON as sent, so a `cache_control` breakpoint changes them.
    await anthropic.messages.create({
      model: 'claude',
      messages,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      tools: [{ ...WEATHER_TOOL, cache_control: { type: 'ephemeral' } }],
    });
    await anthropic.messages.create({ model: 'claude', messages });

    expect(endedSpans.map(hashes)).toEqual([
      { tools: 'd02cb9adda84be28', system: '776e84186ddaa3b9' },
      { tools: '20a37e77f12e237c', system: '6007219e748f1109' },
      { tools: undefined, system: undefined },
    ]);
  });

  it.each([true, false])(
    'hashes OpenAI tools and leading system messages with recordInputs: %s',
    async recordInputs => {
      const endedSpans = setupClient();
      const openai = instrumentOpenAiClient(
        {
          chat: { completions: { create: vi.fn().mockResolvedValue({ id: 'chat', choices: [] }) } },
          responses: { create: vi.fn().mockResolvedValue({ id: 'resp', output: [] }) },
        },
        { recordInputs },
      );

      await openai.chat.completions.create({
        model: 'gpt-4',
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: 'hello' },
          { role: 'system', content: 'Answer in French.' },
        ],
        tools: [{ type: 'function', function: OPENAI_FUNCTION }],
      });
      await openai.responses.create({
        model: 'gpt-4',
        instructions: SYSTEM_PROMPT,
        input: 'hello',
        tools: [{ type: 'function', ...OPENAI_FUNCTION }],
      });
      await openai.responses.create({
        model: 'gpt-4',
        input: [
          { role: 'developer', content: SYSTEM_PROMPT },
          { role: 'user', content: 'hello' },
        ],
      });

      expect(endedSpans.map(hashes)).toEqual([
        { tools: 'f48d4663c473d689', system: '6a5ece0dad192db8' },
        { tools: '4805d7a22e6f7471', system: '776e84186ddaa3b9' },
        { tools: undefined, system: 'c8deddee8fe0b279' },
      ]);
    },
  );

  it.each([true, false])(
    'hashes Anthropic messages so the prefix matches the previous call with recordInputs: %s',
    async recordInputs => {
      const endedSpans = setupClient();
      const anthropic = instrumentAnthropicAiClient(
        { messages: { create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }) } },
        { recordInputs },
      );
      const userMessage = (text: string, cacheBreakpoint: boolean): Record<string, unknown> => ({
        role: 'user',
        content: [{ type: 'text', text, ...(cacheBreakpoint ? { cache_control: { type: 'ephemeral' } } : {}) }],
      });
      const reply = { role: 'assistant', content: 'Rainy, 57°F.' };

      // The app moves the cache breakpoint to the newest message on each call.
      await anthropic.messages.create({ model: 'claude', messages: [userMessage('Weather in Paris?', true)] });
      await anthropic.messages.create({
        model: 'claude',
        messages: [userMessage('Weather in Paris?', false), reply, userMessage('And tomorrow?', true)],
      });
      // The app summarized the history, so the cached messages no longer match.
      await anthropic.messages.create({
        model: 'claude',
        messages: [
          userMessage('Summary: the user asked about the weather in Paris.', false),
          reply,
          userMessage('And the day after?', true),
        ],
      });

      const [first, second, third] = endedSpans.map(messageHashes);
      // The same value as the Python SDK gives for these messages.
      expect(first).toEqual({ messages: 'f51a115a85e563e7', prefix: undefined });
      expect(second?.prefix).toBe(first?.messages);
      expect(third?.prefix).toBeDefined();
      expect(third?.prefix).not.toBe(second?.messages);
    },
  );

  it('hashes OpenAI Responses input items and system instructions', async () => {
    const endedSpans = setupClient();
    const openai = instrumentOpenAiClient(
      { responses: { create: vi.fn().mockResolvedValue({ id: 'resp', output: [] }) } },
      { recordInputs: false },
    );
    const developerMessage = { role: 'developer', content: SYSTEM_PROMPT };
    const userMessage = { role: 'user', content: 'hello' };

    await openai.responses.create({ model: 'gpt-4', input: [developerMessage, userMessage] });
    // The model's latest turn is the reasoning and function call items.
    await openai.responses.create({
      model: 'gpt-4',
      input: [
        developerMessage,
        userMessage,
        { type: 'reasoning', id: 'rs_1', summary: [] },
        { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call_1', output: 'rainy' },
      ],
    });
    // With a stored conversation, the input holds only the new items.
    await openai.responses.create({
      model: 'gpt-4',
      previous_response_id: 'resp_1',
      input: [{ role: 'user', content: 'And tomorrow?' }],
    });

    // With both `instructions` and leading developer messages, the hash covers both.
    for (const content of ['Answer in French.', 'Answer in German.']) {
      await openai.responses.create({
        model: 'gpt-4',
        instructions: SYSTEM_PROMPT,
        input: [{ role: 'developer', content }, userMessage],
      });
    }

    const [first, second, third] = endedSpans.map(messageHashes);
    const [fourth, fifth] = endedSpans.slice(3).map(hashes);
    expect(fourth?.system).toBeDefined();
    expect(fourth?.system).not.toBe(fifth?.system);
    expect(first).toEqual({ messages: 'e920b204bce6401c', prefix: undefined });
    expect(second?.prefix).toBe(first?.messages);
    expect(third).toEqual({ messages: undefined, prefix: undefined });
  });

  it('skips tools that cannot be serialized', async () => {
    const endedSpans = setupClient();
    const anthropic = instrumentAnthropicAiClient(
      { messages: { create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }) } },
      { recordInputs: false },
    );
    const tool: Record<string, unknown> = { name: 'loop' };
    tool.self = tool;

    await anthropic.messages.create({
      model: 'claude',
      messages: [{ role: 'user', content: 'Hello' }],
      system: SYSTEM_PROMPT,
      tools: [tool],
    });

    expect(hashes(endedSpans[0])).toEqual({ tools: undefined, system: '776e84186ddaa3b9' });
  });
});
