import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getMainCarrier, setCurrentClient, spanToStaticSpanJSON } from '@sentry/core';
import type { Span } from '@sentry/core';
import { instrumentAnthropicAiClient } from '../../../../src/ai/anthropic-ai';
import {
  GEN_AI_SYSTEM_INSTRUCTIONS_HASH_ATTRIBUTE,
  GEN_AI_TOOL_DEFINITIONS_HASH_ATTRIBUTE,
} from '../../../../src/ai/core/gen-ai-attributes';
import { canonicalJson, canonicalJsonSlow, setGenAiRequestHashFunction } from '../../../../src/ai/core/request-hash';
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

// The tools of the sentry-python OpenAI tests.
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

describe('canonicalJson', () => {
  it.each([
    ['tools', [WEATHER_TOOL]],
    ['nested cache_control', [{ type: 'text', text: 'Hi', cache_control: { type: 'ephemeral' } }]],
    ['unsorted and unicode keys', { b: 1, a: { z: [1, 'two', null], é: true, A: 'x' } }],
    ['undefined members and array items', { a: undefined, b: [undefined, () => 1] }],
    ['integer-like keys', { 10: 'a', 2: 'b', a: 'c', '01': 'd' }],
    ['nested integer-like keys', [{ properties: { 1: { type: 'string' }, name: { type: 'string' } } }]],
    ['toJSON', { when: new Date(0), custom: { toJSON: () => ({ y: 1, x: 2 }) } }],
    ['toJSON that returns an object with toJSON', { custom: { toJSON: () => ({ b: 1, toJSON: () => 'x' }) } }],
    ['string', 'You are a helpful assistant'],
  ])('gives the same JSON on the fast and slow paths for %s', (_name, value) => {
    expect(canonicalJson(value)).toBe(canonicalJsonSlow(value));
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

  it.each([true, false])('hashes Anthropic tools and system prompts with recordInputs: %s', async recordInputs => {
    const endedSpans = setupClient();
    const anthropic = instrumentAnthropicAiClient(
      { messages: { create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }) } },
      { recordInputs },
    );
    const messages = [{ role: 'user', content: 'Hello' }];

    await anthropic.messages.create({ model: 'claude', messages, system: SYSTEM_PROMPT, tools: [WEATHER_TOOL] });
    // Moved cache breakpoints do not change the tools hash.
    await anthropic.messages.create({
      model: 'claude',
      messages,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      tools: [{ ...WEATHER_TOOL, cache_control: { type: 'ephemeral' } }],
    });
    await anthropic.messages.create({ model: 'claude', messages });

    expect(endedSpans.map(hashes)).toEqual([
      { tools: '9faa2f609693ce94', system: '776e84186ddaa3b9' },
      { tools: '9faa2f609693ce94', system: 'f6627a526a7f0ea5' },
      { tools: undefined, system: undefined },
    ]);
  });

  it('sorts integer-like object keys like other keys', async () => {
    const endedSpans = setupClient();
    const anthropic = instrumentAnthropicAiClient({
      messages: { create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }) },
    });

    await anthropic.messages.create({
      model: 'claude',
      messages: [{ role: 'user', content: 'Hello' }],
      system: 'Tu es un assistant serviable. 👋',
      tools: [{ name: 't', input_schema: { properties: { '2': { type: 'string' }, '10': { type: 'string' } } } }],
    });

    // Computed with Python's `json.dumps(sort_keys=True, separators=(",", ":"), ensure_ascii=False)`.
    expect(hashes(endedSpans[0])).toEqual({ tools: '4975262c99e2ed98', system: 'ee210493eccc572b' });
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

      // The same values as the sentry-python tests for the same requests.
      expect(endedSpans.map(hashes)).toEqual([
        { tools: '70fa612a9e191fe0', system: '5278c395f9a424a4' },
        { tools: '24df1612c955df8e', system: '776e84186ddaa3b9' },
        { tools: undefined, system: '7f62469f38f0303b' },
      ]);
    },
  );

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
