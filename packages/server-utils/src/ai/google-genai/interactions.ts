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
    case 'image':
    case 'audio':
    case 'video':
    case 'document':
      return typeof content.uri === 'string'
        ? { type: 'uri', modality: content.type, mime_type: content.mime_type, uri: content.uri }
        : { type: 'blob', modality: content.type, mime_type: content.mime_type };
    default:
      // Thoughts and server-side tool steps are not part of the conversation.
      return undefined;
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
    if (typeof item === 'string' || !isObjectLike(item)) {
      userParts.push(...contentToParts(item));
    } else if (typeof item.role === 'string') {
      messages.push({
        role: item.role === 'model' ? 'assistant' : (item.role as GenAiMessage['role']),
        parts: contentToParts(item.content),
      });
    } else if (item.type === 'user_input') {
      messages.push({ role: 'user', parts: contentToParts(item.content) });
    } else if (item.type === 'model_output') {
      messages.push({ role: 'assistant', parts: contentToParts(item.content) });
    } else if (item.type === 'function_call') {
      messages.push({ role: 'assistant', parts: contentToParts(item) });
    } else if (item.type === 'function_result') {
      messages.push({ role: 'tool', parts: contentToParts(item) });
    } else {
      userParts.push(...contentToParts(item));
    }
  }

  if (userParts.length) {
    messages.push({ role: 'user', parts: userParts });
  }

  return messages.filter(message => message.parts.length);
}

/** The steps of a response also echo the user input, so only the model's own steps are output. */
function outputToParts(response: Record<string, unknown>): GenAiMessagePart[] {
  const items = Array.isArray(response.steps)
    ? response.steps
    : Array.isArray(response.outputs)
      ? response.outputs
      : [];
  return items.filter(isObjectLike).flatMap(item => {
    if (item.type === 'model_output') {
      return contentToParts(item.content);
    }
    return item.type === 'text' || item.type === 'function_call' ? contentToParts(item) : [];
  });
}

function getUsage(usage: Record<string, unknown>): Partial<StreamResponseState> {
  const num = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);
  const input = num(usage.total_input_tokens);
  const output = num(usage.total_output_tokens);
  const thoughts = num(usage.total_thought_tokens);
  return {
    // Like `generateContent`, tool-use prompt tokens count as input and thoughts as output.
    promptTokens: input !== undefined ? input + (num(usage.total_tool_use_tokens) ?? 0) : undefined,
    completionTokens: output !== undefined || thoughts !== undefined ? (output ?? 0) + (thoughts ?? 0) : undefined,
    cacheReadInputTokens: num(usage.total_cached_tokens),
    totalTokens: num(usage.total_tokens),
    reasoningOutputTokens: thoughts,
  };
}

export function addInteractionResponseAttributes(span: Span, response: unknown, recordOutputs: boolean): void {
  if (!isObjectLike(response)) {
    return;
  }

  if (typeof response.id === 'string') span.setAttribute(GEN_AI_RESPONSE_ID, response.id);
  if (typeof response.model === 'string') span.setAttribute(GEN_AI_RESPONSE_MODEL, response.model);

  if (isObjectLike(response.usage)) {
    const usage = getUsage(response.usage);
    span.setAttributes(
      getTokenUsageAttributes(
        usage.promptTokens,
        usage.completionTokens,
        undefined,
        usage.cacheReadInputTokens,
        usage.totalTokens,
      ),
    );
    if (usage.reasoningOutputTokens !== undefined) {
      span.setAttribute(GEN_AI_USAGE_REASONING_OUTPUT_TOKENS, usage.reasoningOutputTokens);
    }
  }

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
          const { id, name, arguments: args } = event.step;
          const hasArgs = isObjectLike(args) && Object.keys(args).length > 0;
          const part: GenAiMessagePart = { type: 'tool_call', id, name, arguments: hasArgs ? stringify(args) : '' };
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
          const { id, model, usage } = event.interaction;
          if (typeof id === 'string') state.responseId = id;
          if (typeof model === 'string') state.responseModel = model;
          if (isObjectLike(usage)) Object.assign(state, getUsage(usage));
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
