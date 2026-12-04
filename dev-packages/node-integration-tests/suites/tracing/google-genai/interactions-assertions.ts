import type { SerializedStreamedSpan } from '@sentry/core';
import { expect } from 'vitest';
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OUTPUT_MESSAGES,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_STREAMING,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_USAGE_INPUT_TOKENS,
  GEN_AI_USAGE_OUTPUT_TOKENS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  GEN_AI_USAGE_TOTAL_TOKENS,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_CHAT, GEN_AI_INVOKE_AGENT } from '@sentry/conventions/op';

const outputMessages = (text: string): string =>
  JSON.stringify([{ role: 'assistant', parts: [{ type: 'text', content: text }] }]);

/** Checks the spans of `scenario-interactions.mjs`, run with recorded inputs and outputs. */
export function expectInteractionSpans(allSpans: SerializedStreamedSpan[]): void {
  const spans = allSpans.filter(span => span.attributes[SENTRY_ORIGIN]?.value === 'auto.ai.google_genai');
  expect(spans.map(span => span.name).sort()).toEqual([
    'chat error-model',
    'chat gemini-2.5-flash',
    'chat gemini-2.5-flash',
    'invoke_agent deep-research-pro-preview-12-2025',
  ]);
  const find = (name: string, streaming?: boolean): SerializedStreamedSpan =>
    spans.find(span => span.name === name && !!span.attributes[GEN_AI_RESPONSE_STREAMING] === !!streaming)!;
  const chat = find('chat gemini-2.5-flash');
  const stream = find('chat gemini-2.5-flash', true);
  const agent = find('invoke_agent deep-research-pro-preview-12-2025');
  const error = find('chat error-model');

  expect(chat.status).toBe('ok');
  expect(chat.attributes[SENTRY_OP]?.value).toBe(GEN_AI_CHAT);
  expect(chat.attributes[GEN_AI_REQUEST_MODEL]?.value).toBe('gemini-2.5-flash');
  expect(chat.attributes[GEN_AI_REQUEST_TEMPERATURE]?.value).toBe(0.5);
  expect(chat.attributes[GEN_AI_RESPONSE_ID]?.value).toBe('interaction-1');
  expect(chat.attributes[GEN_AI_SYSTEM_INSTRUCTIONS]?.value).toBe(
    JSON.stringify([{ type: 'text', content: 'Be brief' }]),
  );
  expect(chat.attributes[GEN_AI_INPUT_MESSAGES]?.value).toBe(
    JSON.stringify([{ role: 'user', parts: [{ type: 'text', content: 'Hello' }] }]),
  );
  // Only the model's own steps are output, not the echoed user input.
  expect(chat.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(outputMessages('Hi there'));
  // Thought tokens count as output, like `generateContent`.
  expect(chat.attributes[GEN_AI_USAGE_INPUT_TOKENS]?.value).toBe(10);
  expect(chat.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(8);
  expect(chat.attributes[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS]?.value).toBe(2);
  expect(chat.attributes[GEN_AI_USAGE_TOTAL_TOKENS]?.value).toBe(18);

  expect(agent.status).toBe('ok');
  expect(agent.attributes[SENTRY_OP]?.value).toBe(GEN_AI_INVOKE_AGENT);
  expect(agent.attributes[GEN_AI_AGENT_NAME]?.value).toBe('deep-research-pro-preview-12-2025');
  expect(agent.attributes[GEN_AI_REQUEST_MODEL]).toBeUndefined();
  expect(agent.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(outputMessages('Research report'));

  expect(stream.status).toBe('ok');
  expect(stream.attributes[GEN_AI_RESPONSE_STREAMING]?.value).toBe(true);
  expect(stream.attributes[GEN_AI_RESPONSE_ID]?.value).toBe('interaction-2');
  expect(stream.attributes[GEN_AI_USAGE_OUTPUT_TOKENS]?.value).toBe(8);
  expect(stream.attributes[GEN_AI_OUTPUT_MESSAGES]?.value).toBe(outputMessages('Hello world'));

  expect(error.status).toBe('error');
  expect(error.attributes[SENTRY_OP]?.value).toBe(GEN_AI_CHAT);
}
