import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStackParser, getMainCarrier, setCurrentClient, spanToStaticSpanJSON } from '@sentry/core';
import { nodeStackLineParser } from '@sentry/core/server';
import type { Span } from '@sentry/core';
import { instrumentAnthropicAiClient } from '../../../../src/ai/anthropic-ai';
import { instrumentGoogleGenAIClient } from '../../../../src/ai/google-genai';
import { instrumentEmbeddingMethod } from '../../../../src/ai/langchain/embeddings';
import { instrumentOpenAiClient } from '../../../../src/ai/openai';
import { getDefaultTestClientOptions, TestClient } from '../../../mocks/client';

function setupClient(tracesSampleRate = 1): Span[] {
  const client = new TestClient(
    getDefaultTestClientOptions({
      dsn: 'https://public@dsn.ingest.sentry.io/1337',
      tracesSampleRate,
      stackParser: createStackParser(nodeStackLineParser()),
    }),
  );
  setCurrentClient(client);
  client.init();

  const endedSpans: Span[] = [];
  client.on('spanEnd', span => endedSpans.push(span));
  return endedSpans;
}

function getCallSite(span: Span): Record<string, unknown> {
  const { data } = spanToStaticSpanJSON(span);
  return {
    'code.file.path': data['code.file.path'],
    'code.function.name': data['code.function.name'],
    'code.line.number': data['code.line.number'],
  };
}

function expectedCallSite(functionName: string): Record<string, unknown> {
  return {
    'code.file.path': expect.stringMatching(/call-site\.test\.ts$/),
    'code.function.name': functionName,
    'code.line.number': expect.any(Number),
  };
}

async function* chatCompletionChunks(): AsyncGenerator<unknown> {
  yield {
    id: 'chunk',
    object: 'chat.completion.chunk',
    model: 'gpt-4',
    choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: 'stop' }],
  };
}

describe('gen_ai call site', () => {
  beforeEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
  });

  afterEach(() => {
    getMainCarrier().__SENTRY__ = undefined;
    vi.restoreAllMocks();
  });

  it('records the caller of an instrumented OpenAI client', async () => {
    const endedSpans = setupClient();
    const openai = instrumentOpenAiClient({
      chat: { completions: { create: vi.fn().mockResolvedValue({ id: 'test', choices: [] }) } },
    });

    async function askOpenAi(): Promise<void> {
      await openai.chat.completions.create({ model: 'gpt-4', messages: [{ role: 'user', content: 'Hello' }] });
    }
    await askOpenAi();

    expect(getCallSite(endedSpans[0]!)).toEqual(expectedCallSite('askOpenAi'));
  });

  it('records the caller of a stream, not the code that consumes it', async () => {
    const endedSpans = setupClient();
    const openai = instrumentOpenAiClient({
      chat: { completions: { create: vi.fn().mockImplementation(() => Promise.resolve(chatCompletionChunks())) } },
    });

    function startStream(): Promise<AsyncIterable<unknown>> {
      return openai.chat.completions.create({
        model: 'gpt-4',
        messages: [{ role: 'user', content: 'Hello' }],
        stream: true,
      }) as Promise<AsyncIterable<unknown>>;
    }
    async function consumeStream(stream: AsyncIterable<unknown>): Promise<void> {
      for await (const _chunk of stream) {
        // drain
      }
    }
    await consumeStream(await startStream());

    expect(getCallSite(endedSpans[0]!)).toEqual(expectedCallSite('startStream'));
  });

  it('records the caller of an instrumented Anthropic client', async () => {
    const endedSpans = setupClient();
    const anthropic = instrumentAnthropicAiClient({
      messages: { create: vi.fn().mockResolvedValue({ id: 'msg', content: [] }) },
    });

    async function askClaude(): Promise<void> {
      await anthropic.messages.create({ model: 'claude', messages: [{ role: 'user', content: 'Hello' }] });
    }
    await askClaude();

    expect(getCallSite(endedSpans[0]!)).toEqual(expectedCallSite('askClaude'));
  });

  it('records the caller of an instrumented Google GenAI client', async () => {
    const endedSpans = setupClient();
    const genai = instrumentGoogleGenAIClient({
      models: { generateContent: vi.fn().mockResolvedValue({ candidates: [] }) },
    });

    async function askGemini(): Promise<void> {
      await genai.models.generateContent({ model: 'gemini', contents: 'Hello' });
    }
    await askGemini();

    expect(getCallSite(endedSpans[0]!)).toEqual(expectedCallSite('askGemini'));
  });

  it('records the caller of an instrumented LangChain embeddings method', async () => {
    const endedSpans = setupClient();
    const embedQuery = instrumentEmbeddingMethod(vi.fn().mockResolvedValue([0.1, 0.2]));

    async function embed(): Promise<void> {
      await embedQuery.call({ model: 'text-embedding-3-small' }, 'Hello');
    }
    await embed();

    expect(getCallSite(endedSpans[0]!)).toEqual(expectedCallSite('embed'));
  });

  it('does not capture a stack for spans that are not sampled', async () => {
    setupClient(0);
    const captureStackTrace = vi.spyOn(Error, 'captureStackTrace');
    const openai = instrumentOpenAiClient({
      chat: { completions: { create: vi.fn().mockResolvedValue({ id: 'test', choices: [] }) } },
    });

    await openai.chat.completions.create({ model: 'gpt-4', messages: [{ role: 'user', content: 'Hello' }] });

    expect(captureStackTrace).not.toHaveBeenCalled();
  });
});
