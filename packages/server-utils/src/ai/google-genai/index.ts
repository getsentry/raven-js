/* eslint-disable typescript-eslint/no-deprecated */
/* eslint-disable max-lines */
import {
  getClient,
  handleCallbackErrors,
  hasSpanStreamingEnabled,
  startSpan,
  startSpanManual,
  stringify,
} from '@sentry/core';
import type { Span, SpanAttributeValue } from '@sentry/core';
import {
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_INPUT_MESSAGES,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_FREQUENCY_PENALTY,
  GEN_AI_REQUEST_MAX_TOKENS,
  GEN_AI_REQUEST_MODEL,
  GEN_AI_REQUEST_PRESENCE_PENALTY,
  GEN_AI_REQUEST_TEMPERATURE,
  GEN_AI_REQUEST_TOP_K,
  GEN_AI_REQUEST_TOP_P,
  GEN_AI_RESPONSE_MODEL,
  GEN_AI_RESPONSE_TEXT,
  GEN_AI_RESPONSE_TOOL_CALLS,
  GEN_AI_SYSTEM_INSTRUCTIONS,
  GEN_AI_TOOL_DEFINITIONS,
  GEN_AI_USAGE_REASONING_OUTPUT_TOKENS,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../core/span-hooks';
import type { InstrumentedMethodEntry } from '../core/utils';
import {
  buildMethodPath,
  getErrorStatus,
  getGenAiSpanOp,
  getRequestSignal,
  getTokenUsageAttributes,
  resolveGenAiCallRecording,
  wrapPromiseWithMethods,
} from '../core/utils';
import { GOOGLE_GENAI_METHOD_REGISTRY, GOOGLE_GENAI_SYSTEM_NAME } from './constants';
import { addDecisionResponseAttributes, getDecisionInputMessages } from './decisions';
import {
  addInteractionInputAttributes,
  addInteractionResponseAttributes,
  extractInteractionRequestAttributes,
  getInteractionOperation,
  getInteractionSpanName,
  instrumentInteractionStream,
} from './interactions';
import { instrumentStream } from './streaming';
import type { Candidate, ContentPart, GoogleGenAICallInfo, GoogleGenAIOptions, GoogleGenAIResponse } from './types';
import type { ContentListUnion, Message, PartListUnion } from './utils';
import {
  candidatesToMessageParts,
  contentUnionToMessages,
  setOutputMessagesAttribute,
  systemInstructionToText,
} from './utils';

/**
 * Extract model from parameters or chat context object
 * For chat instances, the model is available on the chat object as 'model' (older versions) or 'modelVersion' (newer versions)
 */
export function extractModel(params: Record<string, unknown>, context?: unknown): string {
  if ('model' in params && typeof params.model === 'string') {
    return params.model;
  }

  // Try to get model from chat context object (chat instance has model property)
  if (context && typeof context === 'object') {
    const contextObj = context as Record<string, unknown>;

    // Check for 'model' property (older versions, and streaming)
    if ('model' in contextObj && typeof contextObj.model === 'string') {
      return contextObj.model;
    }

    // Check for 'modelVersion' property (newer versions)
    if ('modelVersion' in contextObj && typeof contextObj.modelVersion === 'string') {
      return contextObj.modelVersion;
    }
  }

  return 'unknown';
}

/**
 * Extract generation config parameters
 */
function extractConfigAttributes(config: Record<string, unknown>): Record<string, SpanAttributeValue> {
  const attributes: Record<string, SpanAttributeValue> = {};

  if ('temperature' in config && typeof config.temperature === 'number') {
    attributes[GEN_AI_REQUEST_TEMPERATURE] = config.temperature;
  }
  if ('topP' in config && typeof config.topP === 'number') {
    attributes[GEN_AI_REQUEST_TOP_P] = config.topP;
  }
  if ('topK' in config && typeof config.topK === 'number') {
    attributes[GEN_AI_REQUEST_TOP_K] = config.topK;
  }
  if ('maxOutputTokens' in config && typeof config.maxOutputTokens === 'number') {
    attributes[GEN_AI_REQUEST_MAX_TOKENS] = config.maxOutputTokens;
  }
  if ('frequencyPenalty' in config && typeof config.frequencyPenalty === 'number') {
    attributes[GEN_AI_REQUEST_FREQUENCY_PENALTY] = config.frequencyPenalty;
  }
  if ('presencePenalty' in config && typeof config.presencePenalty === 'number') {
    attributes[GEN_AI_REQUEST_PRESENCE_PENALTY] = config.presencePenalty;
  }

  return attributes;
}

/**
 * Extract request attributes from method arguments
 * Builds the base attributes for span creation including system info, model, and config
 */
export function extractRequestAttributes(
  operationName: string,
  params?: Record<string, unknown>,
  context?: unknown,
  recordInputs = true,
): Record<string, SpanAttributeValue> {
  if (operationName === 'interactions') {
    return extractInteractionRequestAttributes(params, recordInputs);
  }

  const attributes: Record<string, SpanAttributeValue> = {
    [GEN_AI_PROVIDER_NAME]: GOOGLE_GENAI_SYSTEM_NAME,
    [GEN_AI_OPERATION_NAME]: operationName,
    [SENTRY_ORIGIN]: 'auto.ai.google_genai',
  };

  if (params) {
    attributes[GEN_AI_REQUEST_MODEL] = extractModel(params, context);

    // Extract generation config parameters
    if ('config' in params && typeof params.config === 'object' && params.config) {
      const config = params.config as Record<string, unknown>;
      Object.assign(attributes, extractConfigAttributes(config));

      // Extract available tools from config
      if (recordInputs && 'tools' in config && Array.isArray(config.tools)) {
        const functionDeclarations = config.tools.flatMap(
          (tool: { functionDeclarations: unknown[] }) => tool.functionDeclarations,
        );
        attributes[GEN_AI_TOOL_DEFINITIONS] = JSON.stringify(functionDeclarations);
      }
    }

    const decisionInput = recordInputs && operationName === 'decide' ? getDecisionInputMessages(params) : undefined;
    if (decisionInput) {
      attributes[GEN_AI_INPUT_MESSAGES] = decisionInput;
    }
  } else {
    attributes[GEN_AI_REQUEST_MODEL] = extractModel({}, context);
  }

  return attributes;
}

/**
 * Add private request attributes to spans.
 * This is only recorded if recordInputs is true.
 * Handles different parameter formats for different Google GenAI methods.
 */
export function addPrivateRequestAttributes(span: Span, params: Record<string, unknown>, operationName: string): void {
  if (operationName === 'interactions') {
    addInteractionInputAttributes(span, params);
    return;
  }

  if (operationName === 'embeddings') {
    const contents = params.contents;
    if (contents != null) {
      span.setAttribute(GEN_AI_EMBEDDINGS_INPUT, stringify(contents, String));
    }
    return;
  }

  // config.systemInstruction: ContentUnion. It has its own attribute, so it never joins the message list.
  if (
    'config' in params &&
    params.config &&
    typeof params.config === 'object' &&
    'systemInstruction' in params.config &&
    params.config.systemInstruction
  ) {
    const systemInstructions = systemInstructionToText(params.config.systemInstruction);
    if (systemInstructions) {
      span.setAttribute(GEN_AI_SYSTEM_INSTRUCTIONS, JSON.stringify([{ type: 'text', content: systemInstructions }]));
    }
  }

  const messages: Message[] = [];

  // For chats.create: history contains the conversation history
  if ('history' in params) {
    messages.push(...contentUnionToMessages(params.history as PartListUnion, 'user'));
  }

  // For models.generateContent: ContentListUnion
  if ('contents' in params) {
    messages.push(...contentUnionToMessages(params.contents as ContentListUnion, 'user'));
  }

  // For chat.sendMessage: message can be PartListUnion
  if ('message' in params) {
    messages.push(...contentUnionToMessages(params.message as PartListUnion, 'user'));
  }

  if (messages.length) {
    span.setAttributes({
      [GEN_AI_INPUT_MESSAGES]: stringify(messages),
    });
  }
}

/**
 * Add response attributes from the Google GenAI response
 * @see https://github.com/googleapis/js-genai/blob/v1.19.0/src/types.ts#L2313
 */
export function addResponseAttributes(
  span: Span,
  response: GoogleGenAIResponse,
  recordOutputs?: boolean,
  operationName?: string,
): void {
  if (!response || typeof response !== 'object') return;

  if (operationName === 'decide') {
    addDecisionResponseAttributes(span, response, !!recordOutputs);
    return;
  }

  if (operationName === 'interactions') {
    addInteractionResponseAttributes(span, response, !!recordOutputs);
    return;
  }

  if (response.modelVersion) {
    span.setAttribute(GEN_AI_RESPONSE_MODEL, response.modelVersion);
  }

  // Add usage metadata if present
  if (response.usageMetadata && typeof response.usageMetadata === 'object') {
    const usage = response.usageMetadata;
    const hasOutput = typeof usage.candidatesTokenCount === 'number' || typeof usage.thoughtsTokenCount === 'number';
    span.setAttributes(
      getTokenUsageAttributes(
        typeof usage.promptTokenCount === 'number'
          ? usage.promptTokenCount + (usage.toolUsePromptTokenCount ?? 0)
          : undefined,
        hasOutput ? (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0) : undefined,
        undefined,
        usage.cachedContentTokenCount,
        usage.totalTokenCount,
      ),
    );
    if (typeof usage.thoughtsTokenCount === 'number') {
      span.setAttribute(GEN_AI_USAGE_REASONING_OUTPUT_TOKENS, usage.thoughtsTokenCount);
    }
  }

  if (recordOutputs) {
    setOutputMessagesAttribute(span, candidatesToMessageParts(response.candidates));
  }

  // Add response text if recordOutputs is enabled
  if (recordOutputs && Array.isArray(response.candidates) && response.candidates.length > 0) {
    const responseTexts = response.candidates
      .map((candidate: Candidate) => {
        if (candidate.content?.parts && Array.isArray(candidate.content.parts)) {
          return candidate.content.parts
            .map((part: ContentPart) => (typeof part.text === 'string' ? part.text : ''))
            .filter((text: string) => text.length > 0)
            .join('');
        }
        return '';
      })
      .filter((text: string) => text.length > 0);

    if (responseTexts.length > 0) {
      span.setAttributes({
        [GEN_AI_RESPONSE_TEXT]: responseTexts.join(''),
      });
    }
  }

  // Add tool calls if recordOutputs is enabled
  if (recordOutputs && response.functionCalls) {
    const functionCalls = response.functionCalls;
    if (Array.isArray(functionCalls) && functionCalls.length > 0) {
      span.setAttributes({
        [GEN_AI_RESPONSE_TOOL_CALLS]: JSON.stringify(functionCalls),
      });
    }
  }
}

/**
 * Recover the config a chat message sends but does not carry in its own arguments.
 *
 * `chats.create()` takes a config that `@google/genai` reuses for every message, resolving each
 * request as `params.config ?? chat.config`. A per-message config therefore replaces the chat
 * config rather than merging into it, and the chat config applies only when the message omits one.
 * That config lives on the chat instance, which both instrumentation paths already hold: the client
 * proxy passes it as the method's `context`, the diagnostics-channel path as `data.self`.
 *
 * The chat `history` stays off the message spans. The SDK does send it, folded into `contents`, and
 * the instance carries the whole transcript, but repeating every past turn on every message span
 * duplicates what earlier spans already reported and grows without bound.
 */
export function resolveChatParams(
  operationName: string,
  params: Record<string, unknown> | undefined,
  context: unknown,
): Record<string, unknown> | undefined {
  // `!= null` mirrors the SDK's `??`: an explicit `null` config falls back to the chat's.
  if (operationName !== 'chat' || params?.config != null || !context || typeof context !== 'object') {
    return params;
  }

  const chatConfig = (context as Record<string, unknown>).config;
  if (!chatConfig || typeof chatConfig !== 'object') {
    return params;
  }

  return { ...params, config: chatConfig };
}

/**
 * Reads the caller's `config.abortSignal` from params resolved by `resolveChatParams`.
 */
export function getAbortSignal(params: Record<string, unknown> | undefined): AbortSignal | undefined {
  return (params?.config as { abortSignal?: AbortSignal } | undefined)?.abortSignal;
}

/** `decisions.create` and `interactions.create` take their abort signal in their request options, not in a `config`. */
export function getCallAbortSignal(
  operationName: string,
  params: Record<string, unknown> | undefined,
  requestOptions: unknown,
): AbortSignal | undefined {
  return operationName === 'decide' || operationName === 'interactions'
    ? getRequestSignal(requestOptions)
    : getAbortSignal(params);
}

/**
 * Instrument any async or synchronous genai method with Sentry spans
 * Handles operations like models.generateContent and chat.sendMessage and chats.create
 * @see https://docs.sentry.io/platforms/javascript/guides/node/tracing/instrumentation/ai-agents-module/#manual-instrumentation
 */
function instrumentMethod<T extends unknown[], R>(
  originalMethod: (...args: T) => R | Promise<R>,
  methodPath: string,
  instrumentedMethod: InstrumentedMethodEntry,
  context: unknown,
  options: GoogleGenAIOptions,
): (...args: T) => R | Promise<R> {
  const isEmbeddings = instrumentedMethod.operation === 'embeddings';

  return new Proxy(originalMethod, {
    apply(target, _, args: T): R | Promise<R> {
      const operationName = instrumentedMethod.operation || 'unknown';
      const params = args[0] as Record<string, unknown> | undefined;
      const call: GoogleGenAICallInfo = { operation: operationName, request: params };
      const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
      const attributeParams = resolveChatParams(operationName, params, context);
      const abortSignal = getCallAbortSignal(operationName, attributeParams, args[1]);
      const requestAttributes = extractRequestAttributes(operationName, attributeParams, context, recordInputs);
      const model = requestAttributes[GEN_AI_REQUEST_MODEL] || 'unknown';
      const client = getClient();
      // With span streaming, omit the `'unknown'` model sentinel so the name stays low-cardinality.
      const spanName =
        (typeof model === 'string' && model !== 'unknown') || !(client && hasSpanStreamingEnabled(client))
          ? `${operationName} ${model}`
          : operationName;

      // Check if this is a streaming method
      if (instrumentedMethod.streaming) {
        // Use startSpanManual for streaming methods to control span lifecycle
        return startSpanManual(
          {
            name: spanName,
            op: getGenAiSpanOp(operationName),
            attributes: requestAttributes,
          },
          async (span: Span) => {
            try {
              if (recordInputs && attributeParams) {
                addPrivateRequestAttributes(span, attributeParams, operationName);
              }
              runGenAiSpanStart(options, span, call);
              const stream = await target.apply(context, args);
              return instrumentStream(stream, span, recordOutputs, abortSignal, result =>
                runGenAiSpanEnd(options, span, call, result),
              ) as R;
            } catch (error) {
              span.setStatus(getErrorStatus(abortSignal));
              runGenAiSpanEnd(options, span, call, { error });
              span.end();
              throw error;
            }
          },
        );
      }
      // Single span for both sync and async operations
      return startSpan(
        {
          name: spanName,
          op: getGenAiSpanOp(operationName),
          attributes: requestAttributes,
        },
        (span: Span) => {
          if (recordInputs && attributeParams) {
            addPrivateRequestAttributes(span, attributeParams, operationName);
          }
          runGenAiSpanStart(options, span, call);

          // The rejection is rethrown to the caller. `startSpan` keeps the status set here.
          return handleCallbackErrors(
            () => target.apply(context, args),
            error => {
              span.setStatus(getErrorStatus(abortSignal));
              runGenAiSpanEnd(options, span, call, { error });
            },
            () => {},
            result => {
              // Only add response attributes for content-producing methods, not for embeddings
              if (!isEmbeddings) {
                addResponseAttributes(span, result, recordOutputs, operationName);
              }
              runGenAiSpanEnd(options, span, call, { response: result });
            },
          );
        },
      );
    },
  });
}

/**
 * `interactions.create` picks its operation from the request (`agent` or `model`) and streams only when
 * `stream: true` is passed, so it does not fit the method registry.
 */
function instrumentInteractionsCreate(
  originalMethod: (...args: unknown[]) => unknown,
  context: unknown,
  options: GoogleGenAIOptions,
): (...args: unknown[]) => unknown {
  return new Proxy(originalMethod, {
    apply(target, _, args: unknown[]): Promise<unknown> {
      const params = args[0] as Record<string, unknown> | undefined;
      const call: GoogleGenAICallInfo = { operation: getInteractionOperation(params), request: params };
      const { recordInputs, recordOutputs } = resolveGenAiCallRecording(options, call);
      const abortSignal = getRequestSignal(args[1]);
      const attributes = extractInteractionRequestAttributes(params, recordInputs);
      attributes[SENTRY_ORIGIN] = 'auto.ai.google_genai';

      let originalResult!: Promise<unknown>;
      const instrumentedPromise = startSpanManual(
        { name: getInteractionSpanName(attributes), op: getGenAiSpanOp(call.operation), attributes },
        (span: Span) => {
          if (recordInputs && params) {
            addInteractionInputAttributes(span, params);
          }
          runGenAiSpanStart(options, span, call);
          // Called synchronously so that the `APIPromise` of `@google/genai` < 2.9 keeps its methods.
          originalResult = target.apply(context, args) as Promise<unknown>;

          return (async () => {
            try {
              const result = await originalResult;
              if (params?.stream === true) {
                return instrumentInteractionStream(
                  result as AsyncIterable<unknown>,
                  span,
                  recordOutputs,
                  abortSignal,
                  r => runGenAiSpanEnd(options, span, call, r),
                );
              }
              addInteractionResponseAttributes(span, result, recordOutputs);
              runGenAiSpanEnd(options, span, call, { response: result });
              span.end();
              return result;
            } catch (error) {
              span.setStatus(getErrorStatus(abortSignal));
              runGenAiSpanEnd(options, span, call, { error });
              span.end();
              throw error;
            }
          })();
        },
      );

      return wrapPromiseWithMethods(originalResult, instrumentedPromise);
    },
  });
}

/**
 * Create a deep proxy for Google GenAI client instrumentation
 * Recursively instruments methods and handles special cases like chats.create
 */
function createDeepProxy<T extends object>(target: T, currentPath = '', options: GoogleGenAIOptions): T {
  const propertyCache = new Map<PropertyKey, { original: unknown; wrapped: unknown }>();

  return new Proxy(target, {
    get: (t, prop, receiver) => {
      const value = Reflect.get(t, prop, receiver);
      const cachedEntry = propertyCache.get(prop);
      if (cachedEntry) {
        if (cachedEntry.original === value) {
          return cachedEntry.wrapped;
        }
        propertyCache.delete(prop);
      }

      const methodPath = buildMethodPath(currentPath, String(prop));

      if (typeof value === 'function' && methodPath === 'interactions.create') {
        const wrapped = instrumentInteractionsCreate(value as (...args: unknown[]) => unknown, t, options);
        propertyCache.set(prop, { original: value, wrapped });
        return wrapped;
      }

      const instrumentedMethod: InstrumentedMethodEntry | undefined =
        GOOGLE_GENAI_METHOD_REGISTRY[methodPath as keyof typeof GOOGLE_GENAI_METHOD_REGISTRY];
      if (typeof value === 'function' && instrumentedMethod) {
        // If an operation is specified, we need to instrument the method itself
        const wrappedMethod = instrumentedMethod.operation
          ? instrumentMethod(value as (...args: unknown[]) => unknown, methodPath, instrumentedMethod, t, options)
          : value.bind(t);

        if (!instrumentedMethod.proxyResultPath) {
          propertyCache.set(prop, { original: value, wrapped: wrappedMethod });
          return wrappedMethod;
        }

        // If a proxyResultPath is specified, we need to proxy the result of the method.
        // Note: This currently only properly handles synchronous methods. For async methods,
        // the Promise itself would be proxied instead of the resolved value. Currently we
        // don't have a case where this is needed, so I'll keep it simple for now.
        const methodWithProxiedResult = function (...args: unknown[]): unknown {
          const result = wrappedMethod(...args);
          if (result && typeof result === 'object') {
            return createDeepProxy(result as object, instrumentedMethod.proxyResultPath, options);
          }
          return result;
        };
        propertyCache.set(prop, { original: value, wrapped: methodWithProxiedResult });
        return methodWithProxiedResult;
      }

      if (typeof value === 'function') {
        // Bind non-instrumented functions to preserve the original `this` context
        const boundMethod = value.bind(t);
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
  });
}

/**
 * Instrument a Google GenAI client with Sentry tracing
 * Can be used across Node.js, Cloudflare Workers, and Vercel Edge
 *
 * @template T - The type of the client that extends client object
 * @param client - The Google GenAI client to instrument
 * @param options - Optional configuration for recording inputs and outputs
 * @returns The instrumented client with the same type as the input
 *
 * @example
 * ```typescript
 * import { GoogleGenAI } from '@google/genai';
 * import { instrumentGoogleGenAIClient } from '@sentry/node';
 *
 * const genAI = new GoogleGenAI({ apiKey: process.env.GOOGLE_GENAI_API_KEY });
 * const instrumentedClient = instrumentGoogleGenAIClient(genAI);
 *
 * // Now both chats.create and sendMessage will be instrumented
 * const chat = instrumentedClient.chats.create({ model: 'gemini-1.5-pro' });
 * const response = await chat.sendMessage({ message: 'Hello' });
 * ```
 */
export function instrumentGoogleGenAIClient<T extends object>(client: T, options?: GoogleGenAIOptions): T {
  return createDeepProxy(client, '', options ?? {});
}
