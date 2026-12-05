// The Interactions API has its own snake_case request and response shapes, unlike `generateContent`.
// `@google/genai` 1.x returns `outputs` and streams `content.delta` / `interaction.complete` events.
// 2.0 and later return `steps` and stream `step.delta` / `interaction.completed` events.
import {
  GEN_AI_AGENT_NAME,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_REQUEST_TOP_P,
  GEN_AI_RESPONSE_ID,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
} from '@sentry/conventions/attributes';
import type { Span, SpanAttributeValue } from '@sentry/core';
import { isObjectLike, stringify } from '@sentry/core';
import type { GenAiSpanResult } from '../core/span-hooks';
import { recordTimeToFirstChunk } from '../core/time-to-first-chunk';
import type { StreamResponseState } from '../core/utils';
import { endStreamSpan, getErrorStatus, getTokenUsageAttributes } from '../core/utils';
import type { GenAiMessage, GenAiMessagePart } from '../types';
import { GOOGLE_GENAI_SYSTEM_NAME } from './constants';
import { setOutputMessagesAttribute } from './utils';

/** A call with `agent` runs one of Google's hosted agents (e.g. Deep Research) rather than a single model call. */
export function getInteractionOperation(params: Record<string, unknown> | undefined): 'chat' | 'invoke_agent' {
  return typeof params?.agent === 'string' ? 'invoke_agent' : 'chat';
}

export function getInteractionSpanName(attributes: Record<string, SpanAttributeValue>): string {
  const operation = attributes[GEN_AI_OPERATION_NAME] as string;
  const target = operation === 'invoke_agent' ? attributes[GEN_AI_AGENT_NAME] : attributes[GEN_AI_REQUEST_MODEL];
  return typeof target === 'string' ? `${operation} ${target}` : operation;
}

export function extractInteractionRequestAttributes(
  params: Record<string, unknown> | undefined,
  recordInputs: boolean,
): Record<string, SpanAttributeValue> {
  const operation = getInteractionOperation(params);
  const attributes: Record<string, SpanAttributeValue> = {
    [GEN_AI_PROVIDER_NAME]: GOOGLE_GENAI_SYSTEM_NAME,
    [GEN_AI_OPERATION_NAME]: operation,
  };

  if (!params) {
    return attributes;
  }

  if (operation === 'invoke_agent') {
    attributes[GEN_AI_AGENT_NAME] = params.agent as string;
  } else if (typeof params.model === 'string') {
    attributes[GEN_AI_REQUEST_MODEL] = params.model;
  }

  if (isObjectLike(params.generation_config)) {
    const { temperature, top_p, max_output_tokens } = params.generation_config;
    if (typeof temperature === 'number') attributes[GEN_AI_REQUEST_TEMPERATURE] = temperature;
    if (typeof top_p === 'number') attributes[GEN_AI_REQUEST_TOP_P] = top_p;
    if (typeof max_output_tokens === 'number') attributes[GEN_AI_REQUEST_MAX_TOKENS] = max_output_tokens;
  }

  if (recordInputs && Array.isArray(params.tools)) {
    attributes[GEN_AI_TOOL_DEFINITIONS] = JSON.stringify(params.tools);
  }

  return attributes;
}

export function addInteractionInputAttributes(span: Span, params: Record<string, unknown>): void {
  if (typeof params.system_instruction === 'string') {
    span.setAttribute(
      GEN_AI_SYSTEM_INSTRUCTIONS,
      JSON.stringify([{ type: 'text', content: params.system_instruction }]),
    );
  }

  const messages = inputToMessages(params.input);
  if (messages.length) {
    span.setAttribute(GEN_AI_INPUT_MESSAGES, stringify(messages));
  }
}

const MEDIA_TYPES = ['image', 'audio', 'video', 'document'];

// The role of each step type that is part of the conversation.
const STEP_ROLES: Record<string, GenAiMessage['role']> = {
  user_input: 'user',
  model_output: 'assistant',
  function_call: 'assistant',
  function_result: 'tool',
};

/**
 * Inline media is reported by modality and media type only: its `data` is base64, which the conventions
 * require to be dropped.
 */
export function interactionContentToPart(content: Record<string, unknown>): GenAiMessagePart | undefined {
  switch (content.type) {
    case 'text':
      return { type: 'text', content: content.text };
    case 'function_call':
      return { type: 'tool_call', id: content.id, name: content.name, arguments: stringify(content.arguments ?? {}) };
    case 'function_result':
      return { type: 'tool_call_response', id: content.call_id, name: content.name, result: stringify(content.result) };
    default:
      // Thoughts and server-side tool steps are not part of the conversation.
      if (!MEDIA_TYPES.includes(content.type as string)) return undefined;
      return typeof content.uri === 'string'
        ? { type: 'uri', modality: content.type, mime_type: content.mime_type, uri: content.uri }
        : { type: 'blob', modality: content.type, mime_type: content.mime_type };
  }
}

function contentToParts(content: unknown): GenAiMessagePart[] {
  if (typeof content === 'string') {
    return [{ type: 'text', content }];
  }
  const list = Array.isArray(content) ? content : [content];
  return list
    .filter(isObjectLike)
    .map(interactionContentToPart)
    .filter((part): part is GenAiMessagePart => !!part);
}

/** `input` is a string, one content, a list of contents (one user turn), a list of turns, or a list of steps. */
function inputToMessages(input: unknown): GenAiMessage[] {
  if (input == null) {
    return [];
  }

  const items = Array.isArray(input) ? input : [input];
  const messages: GenAiMessage[] = [];
  const userParts: GenAiMessagePart[] = [];

  for (const item of items) {
    const role = isObjectLike(item)
      ? ((item.role as string | undefined) ?? STEP_ROLES[item.type as string])
      : undefined;
    if (role && isObjectLike(item)) {
      // A turn or a user or model step holds its parts in `content`; a tool call or result step is a part itself.
      messages.push({
        role: role === 'model' ? 'assistant' : (role as GenAiMessage['role']),
        parts: contentToParts(item.content ?? item),
      });
    } else {
      userParts.push(...contentToParts(item));
    }
  }

  if (userParts.length) {
    messages.push({ role: 'user', parts: userParts });
  }

  return messages.filter(message => message.parts.length);
}

/** The steps of a response also echo the user input and tool results, which are not output. */
function outputToParts(response: Record<string, unknown>): GenAiMessagePart[] {
  const items = (response.steps ?? response.outputs) as unknown[] | undefined;
  return (Array.isArray(items) ? items : []).flatMap(item =>
    isObjectLike(item) && item.type !== 'function_result'
      ? contentToParts(item.type === 'model_output' ? item.content : item)
      : [],
  );
}

/** Shared with `decisions.create`, which reports usage the same way. */
export function getInteractionUsageAttributes(usage: unknown): Record<string, number> {
  if (!isObjectLike(usage)) {
    return {};
  }
  const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);
  const input = num(usage.total_input_tokens);
  const output = num(usage.total_output_tokens);
  const thoughts = num(usage.total_thought_tokens);
  const attributes = getTokenUsageAttributes(
    // Like `generateContent`, tool-use prompt tokens count as input and thoughts as output.
    input !== undefined ? input + (num(usage.total_tool_use_tokens) ?? 0) : undefined,
    output !== undefined || thoughts !== undefined ? (output ?? 0) + (thoughts ?? 0) : undefined,
    undefined,
    num(usage.total_cached_tokens),
    num(usage.total_tokens),
  );
  if (thoughts !== undefined) {
    attributes[GEN_AI_USAGE_REASONING_OUTPUT_TOKENS] = thoughts;
  }
  return attributes;
}

export function addInteractionResponseAttributes(span: Span, response: unknown, recordOutputs: boolean): void {
  if (!isObjectLike(response)) {
    return;
  }

  if (typeof response.id === 'string') span.setAttribute(GEN_AI_RESPONSE_ID, response.id);
  if (typeof response.model === 'string') span.setAttribute(GEN_AI_RESPONSE_MODEL, response.model);
  span.setAttributes(getInteractionUsageAttributes(response.usage));

  if (recordOutputs) {
    setOutputMessagesAttribute(span, outputToParts(response));
  }
}

/** Collects the streamed events. Usage, id and model arrive on the final `interaction.complete(d)` event. */
export async function* instrumentInteractionStream(
  stream: AsyncIterable<unknown>,
  span: Span,
  recordOutputs: boolean,
  abortSignal?: AbortSignal,
  beforeSpanEnd?: (result: GenAiSpanResult<never>) => void,
): AsyncGenerator<unknown, void, unknown> {
  const state: StreamResponseState = { responseTexts: [], finishReasons: [], toolCalls: [] };
  const outputParts: GenAiMessagePart[] = [];
  // From 2.0 a tool call starts with a `step.start` event, and its arguments can follow as `arguments_delta` parts.
  const toolCalls = new Map<unknown, GenAiMessagePart>();
  const result: GenAiSpanResult<never> = {};

  try {
    for await (const event of stream) {
      if (isObjectLike(event)) {
        if (event.event_type === 'step.start' && isObjectLike(event.step) && event.step.type === 'function_call') {
          recordTimeToFirstChunk(span);
          const part = interactionContentToPart(event.step) as GenAiMessagePart;
          // Arguments that follow as deltas start from an empty object.
          if (part.arguments === '{}') part.arguments = '';
          toolCalls.set(event.index, part);
          if (recordOutputs) outputParts.push(part);
        } else if (isObjectLike(event.delta) && event.delta.type === 'arguments_delta') {
          const part = toolCalls.get(event.index);
          if (part && typeof event.delta.arguments === 'string') part.arguments += event.delta.arguments;
        } else if (
          (event.event_type === 'content.delta' || event.event_type === 'step.delta') &&
          isObjectLike(event.delta)
        ) {
          const part = interactionContentToPart(event.delta);
          if (part) {
            recordTimeToFirstChunk(span);
            if (recordOutputs) outputParts.push(part);
          }
        } else if (
          (event.event_type === 'interaction.complete' || event.event_type === 'interaction.completed') &&
          isObjectLike(event.interaction)
        ) {
          addInteractionResponseAttributes(span, event.interaction, false);
        }
      }
      yield event;
    }
  } catch (error) {
    span.setStatus(getErrorStatus(abortSignal));
    result.error = error;
    throw error;
  } finally {
    if (recordOutputs) {
      setOutputMessagesAttribute(span, outputParts);
    }
    endStreamSpan(span, state, recordOutputs, () => beforeSpanEnd?.(result));
  }
}
