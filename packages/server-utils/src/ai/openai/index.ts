/* eslint-disable typescript-eslint/no-deprecated */
import { DEBUG_BUILD } from '../../debug-build';
import { getClient, hasSpanStreamingEnabled, startSpan, startSpanManual, debug, stringify } from '@sentry/core';
import type { Span, SpanAttributeValue } from '@sentry/core';
import {
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import type { InstrumentedMethodEntry } from '../core/utils';
import {
  buildMethodPath,
  extractSystemInstructions,
  getErrorStatus,
  getGenAiSpanOp,
  getRequestSignal,
  resolveGenAiCallRecording,
  wrapPromiseWithMethods,
} from '../core/utils';
import { getLeadingSystemMessages, setRequestHashAttributes } from '../core/request-hash';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../core/span-hooks';
import { OPENAI_METHOD_REGISTRY } from './constants';
import { instrumentStream } from './streaming';
import type { ChatCompletionChunk, OpenAiCallInfo, OpenAiOptions, OpenAIStream, ResponseStreamingEvent } from './types';
import { getDecisionInputMessages } from './mapping';
import { addResponseAttributes, extractRequestParameters } from './utils';

/**
 * Extract available tools from request parameters
 */
function extractAvailableTools(params: Record<string, unknown>): string | undefined {
  const tools = Array.isArray(params.tools) ? params.tools : [];
  const hasWebSearchOptions = params.web_search_options && typeof params.web_search_options === 'object';
  const webSearchOptions = hasWebSearchOptions
    ? [{ type: 'web_search_options', ...(params.web_search_options as Record<string, unknown>) }]
    : [];

  const availableTools = [...tools, ...webSearchOptions];
  if (availableTools.length === 0) {
    return undefined;
  }

  try {
    return JSON.stringify(availableTools);
  } catch (error) {
    DEBUG_BUILD && debug.error('Failed to serialize OpenAI tools:', error);
    return undefined;
  }
}

/**
 * Extract request attributes from method arguments
 */
export function extractRequestAttributes(
  args: unknown[],
  operationName: string,
  recordInputs: boolean,
): Record<string, unknown> {
  const attributes: Record<string, unknown> = {
    [GEN_AI_PROVIDER_NAME]: 'openai',
    [GEN_AI_OPERATION_NAME]: operationName,
    [SENTRY_ORIGIN]: 'auto.ai.openai',
  };

  if (args.length > 0 && typeof args[0] === 'object' && args[0] !== null) {
    const params = args[0] as Record<string, unknown>;

    if (recordInputs) {
      attributes[GEN_AI_TOOL_DEFINITIONS] = extractAvailableTools(params);
    }

    Object.assign(attributes, extractRequestParameters(params));

    if (recordInputs && operationName === 'decide') {
      attributes[GEN_AI_INPUT_MESSAGES] = getDecisionInputMessages(params);
    }
  } else {
    attributes[GEN_AI_REQUEST_MODEL] = 'unknown';
  }

  return attributes;
}

// Extract and record AI request inputs, if present. This is intentionally separate from response attributes.
export function addRequestAttributes(span: Span, params: Record<string, unknown>, operationName: string): void {
  // A decision's input is recorded when its span starts, in `extractRequestAttributes`.
  if (operationName === 'decide') {
    return;
  }

  // Store embeddings input on a separate attribute
  if (operationName === 'embeddings' && 'input' in params) {
    const input = params.input;

    // No input provided
    if (input == null) {
      return;
    }

    // Empty input string
    if (typeof input === 'string' && input.length === 0) {
      return;
    }

    // Empty array input
    if (Array.isArray(input) && input.length === 0) {
      return;
    }

    span.setAttribute(GEN_AI_EMBEDDINGS_INPUT, stringify(input, String));
    return;
  }

  const src = 'input' in params ? params.input : 'messages' in params ? params.messages : undefined;

  if (!src) {
    return;
  }

  if (Array.isArray(src) && src.length === 0) {
    return;
  }

  const { systemInstructions, filteredMessages } = extractSystemInstructions(src);

  if (systemInstructions) {
    span.setAttribute(GEN_AI_SYSTEM_INSTRUCTIONS, systemInstructions);
  }

  span.setAttribute(GEN_AI_INPUT_MESSAGES, stringify(filteredMessages));
}

/**
 * Add the hashes of the request's tools, system instructions, and messages to spans.
 * Unlike the request inputs, these are recorded whether or not recordInputs is true.
 */
export function addRequestHashAttributes(span: Span, params: Record<string, unknown>): void {
  const { tools, instructions, messages, input, previous_response_id, conversation } = params;
  const inputMessages = Array.isArray(messages) ? messages : input;
  const systemMessages = getLeadingSystemMessages(inputMessages);
  // The model gets both: `instructions`, then the leading system messages of the input.
  const systemInstructions =
    typeof instructions === 'string' && instructions
      ? systemMessages.length > 0
        ? [instructions, ...systemMessages]
        : instructions
      : systemMessages;
  // With a stored conversation, the input holds only the new items.
  const storedConversation = Boolean(previous_response_id) || Boolean(conversation);
  setRequestHashAttributes(span, tools, systemInstructions, storedConversation ? undefined : inputMessages);
}

/**
 * Instrument a method with Sentry spans
 * Following Sentry AI Agents Manual Instrumentation conventions
 * @see https://docs.sentry.io/platforms/javascript/guides/node/tracing/instrumentation/ai-agents-module/#manual-instrumentation
 */
function instrumentMethod<T extends unknown[], R>(
  originalMethod: (...args: T) => Promise<R>,
  methodPath: string,
  instrumentedMethod: InstrumentedMethodEntry,
  context: unknown,
  options: OpenAiOptions,
): (...args: T) => Promise<R> {
  return function instrumentedCall(...args: T): Promise<R> {
    const operationName = instrumentedMethod.operation || 'unknown';
    const params = args[0] as Record<string, unknown> | undefined;
    const call: OpenAiCallInfo = { operation: operationName, request: params };
    const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
    const requestAttributes = extractRequestAttributes(args, operationName, recordInputs);
    const model = (requestAttributes[GEN_AI_REQUEST_MODEL] as string) || 'unknown';

    const isStreamRequested = params && typeof params === 'object' && params.stream === true;
    const abortSignal = getRequestSignal(args[1]);
    const client = getClient();

    const spanConfig = {
      // With span streaming, omit the `'unknown'` model sentinel so the name stays low-cardinality.
      name:
        model !== 'unknown' || !(client && hasSpanStreamingEnabled(client))
          ? `${operationName} ${model}`
          : operationName,
      op: getGenAiSpanOp(operationName),
      attributes: requestAttributes as Record<string, SpanAttributeValue>,
    };

    if (isStreamRequested) {
      let originalResult!: Promise<R>;

      const instrumentedPromise = startSpanManual(spanConfig, (span: Span) => {
        originalResult = originalMethod.apply(context, args);

        if (params) {
          addRequestHashAttributes(span, params);
        }
        if (recordInputs && params) {
          addRequestAttributes(span, params, operationName);
        }
        runGenAiSpanStart(options, span, call);

        // Return async processing
        return (async () => {
          try {
            const result = await originalResult;
            return instrumentStream(
              result as OpenAIStream<ChatCompletionChunk | ResponseStreamingEvent>,
              span,
              recordOutputs,
              streamResult => runGenAiSpanEnd(options, span, call, streamResult),
            ) as unknown as R;
          } catch (error) {
            span.setStatus(getErrorStatus(abortSignal));
            runGenAiSpanEnd(options, span, call, { error });
            span.end();
            throw error;
          }
        })();
      });

      return wrapPromiseWithMethods(originalResult, instrumentedPromise);
    }

    // Non-streaming
    let originalResult!: Promise<R>;

    const instrumentedPromise = startSpan(spanConfig, (span: Span) => {
      // Call synchronously to capture the promise
      originalResult = originalMethod.apply(context, args);

      if (params) {
        addRequestHashAttributes(span, params);
      }
      if (recordInputs && params) {
        addRequestAttributes(span, params, operationName);
      }
      runGenAiSpanStart(options, span, call);

      return originalResult.then(
        result => {
          addResponseAttributes(span, result, recordOutputs, operationName);
          runGenAiSpanEnd(options, span, call, { response: result });
          return result;
        },
        error => {
          span.setStatus(getErrorStatus(abortSignal));
          runGenAiSpanEnd(options, span, call, { error });
          throw error;
        },
      );
    });

    return wrapPromiseWithMethods(originalResult, instrumentedPromise);
  };
}

/**
 * Create a deep proxy for OpenAI client instrumentation
 */
function createDeepProxy<T extends object>(target: T, currentPath = '', options: OpenAiOptions): T {
  const propertyCache = new Map<PropertyKey, { original: unknown; wrapped: unknown }>();

  return new Proxy(target, {
    get(obj: object, prop: string | symbol): unknown {
      const value = Reflect.get(obj, prop) as unknown;
      const cachedEntry = propertyCache.get(prop);
      if (cachedEntry) {
        if (cachedEntry.original === value) {
          return cachedEntry.wrapped;
        }
        propertyCache.delete(prop);
      }

      const methodPath = buildMethodPath(currentPath, String(prop));

      const instrumentedMethod = OPENAI_METHOD_REGISTRY[methodPath as keyof typeof OPENAI_METHOD_REGISTRY];
      if (typeof value === 'function' && instrumentedMethod) {
        const wrappedMethod = instrumentMethod(
          value as (...args: unknown[]) => Promise<unknown>,
          methodPath,
          instrumentedMethod,
          obj,
          options,
        );
        propertyCache.set(prop, { original: value, wrapped: wrappedMethod });
        return wrappedMethod;
      }

      if (typeof value === 'function') {
        // Bind non-instrumented functions to preserve the original `this` context,
        // which is required for accessing private class fields (e.g. #baseURL) in OpenAI SDK v5.
        const boundMethod = value.bind(obj);
        propertyCache.set(prop, { original: value, wrapped: boundMethod });
        return boundMethod;
      }

      if (value && typeof value === 'object') {
        const nestedProxy = createDeepProxy(value, methodPath, options);
        propertyCache.set(prop, { original: value, wrapped: nestedProxy });
        return nestedProxy;
      }

      return value;
    },
  }) as T;
}

/**
 * Instrument an OpenAI client with Sentry tracing
 * Can be used across Node.js, Cloudflare Workers, and Vercel Edge
 */
export function instrumentOpenAiClient<T extends object>(client: T, options?: OpenAiOptions): T {
  return createDeepProxy(client, '', options ?? {});
}
