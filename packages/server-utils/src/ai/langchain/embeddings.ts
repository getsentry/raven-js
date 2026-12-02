import { getClient, hasSpanStreamingEnabled, SPAN_STATUS_ERROR, startSpan, stringify } from '@sentry/core';
import type { SpanAttributeValue } from '@sentry/core';
import {
  GEN_AI_EMBEDDINGS_INPUT,
  GEN_AI_OPERATION_NAME,
  GEN_AI_PROVIDER_NAME,
  GEN_AI_REQUEST_MODEL,
  SENTRY_OP,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { GEN_AI_EMBEDDINGS } from '@sentry/conventions/op';
import {
  GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE,
  GEN_AI_REQUEST_ENCODING_FORMAT_ATTRIBUTE,
} from '../core/gen-ai-attributes';
import { captureGenAiCallSite } from '../core/call-site';
import { runGenAiSpanEnd, runGenAiSpanStart } from '../core/span-hooks';
import { resolveGenAiCallRecording } from '../core/utils';
import { LANGCHAIN_ORIGIN } from './constants';
import type { LangChainEmbeddingsCallInfo, LangChainOptions } from './types';

/**
 * Infers the AI provider system name from the embedding class instance.
 */
function inferSystemFromInstance(instance: Record<string, unknown>): string {
  const name = (instance.constructor as { name?: string })?.name ?? '';
  if (name.includes('OpenAI')) return 'openai';
  if (name.includes('Google')) return 'google_genai';
  if (name.includes('Mistral')) return 'mistralai';
  if (name.includes('Vertex')) return 'google_vertexai';
  if (name.includes('Bedrock')) return 'aws_bedrock';
  if (name.includes('Ollama')) return 'ollama';
  if (name.includes('Cloudflare')) return 'cloudflare';
  if (name.includes('Cohere')) return 'cohere';
  return 'langchain';
}

/**
 * Extracts span attributes from a LangChain embedding class instance.
 */
function extractEmbeddingAttributes(instance: unknown): Record<string, unknown> {
  const embeddingsInstance = (instance ?? {}) as Record<string, unknown>;

  const attributes: Record<string, unknown> = {
    [SENTRY_ORIGIN]: LANGCHAIN_ORIGIN,
    [SENTRY_OP]: GEN_AI_EMBEDDINGS,
    [GEN_AI_OPERATION_NAME]: 'embeddings',
    [GEN_AI_REQUEST_MODEL]: embeddingsInstance.model ?? 'unknown',
  };

  attributes[GEN_AI_PROVIDER_NAME] = inferSystemFromInstance(embeddingsInstance);
  if ('dimensions' in embeddingsInstance) {
    attributes[GEN_AI_REQUEST_DIMENSIONS_ATTRIBUTE] = embeddingsInstance.dimensions;
  }
  if ('encodingFormat' in embeddingsInstance) {
    attributes[GEN_AI_REQUEST_ENCODING_FORMAT_ATTRIBUTE] = embeddingsInstance.encodingFormat;
  }

  return attributes;
}

/**
 * Builds the span options for a LangChain embedding call from the embeddings instance and input.
 *
 * @internal Exported so the diagnostics-channel (orchestrion) instrumentation can build the same
 * span as the prototype-patching path below.
 */
export function _INTERNAL_getLangChainEmbeddingsSpanOptions(
  instance: unknown,
  call: LangChainEmbeddingsCallInfo,
  options: LangChainOptions = {},
): { name: string; attributes: Record<string, SpanAttributeValue> } {
  const { input } = call;
  const { recordInputs } = resolveGenAiCallRecording(options, call);
  const attributes = extractEmbeddingAttributes(instance);
  const modelName = attributes[GEN_AI_REQUEST_MODEL] || 'unknown';
  const client = getClient();

  if (recordInputs && input != null) {
    attributes[GEN_AI_EMBEDDINGS_INPUT] = stringify(input, String);
  }

  return {
    // With span streaming, omit the `'unknown'` model sentinel so the name stays low-cardinality.
    name:
      (typeof modelName === 'string' && modelName !== 'unknown') || !(client && hasSpanStreamingEnabled(client))
        ? `embeddings ${modelName}`
        : 'embeddings',
    attributes: attributes as Record<string, SpanAttributeValue>,
  };
}

/**
 * Wraps a LangChain embedding method (embedQuery or embedDocuments) to create Sentry spans.
 *
 * Used internally by the Node.js auto-instrumentation to patch embedding class prototypes.
 */
export function instrumentEmbeddingMethod(
  originalMethod: (...args: unknown[]) => Promise<unknown>,
  options: LangChainOptions = {},
): (...args: unknown[]) => Promise<unknown> {
  return new Proxy(originalMethod, {
    apply: function instrumentedApply(target, thisArg, args: unknown[]): Promise<unknown> {
      const call: LangChainEmbeddingsCallInfo = { operation: 'embeddings', input: args[0] };
      return startSpan(_INTERNAL_getLangChainEmbeddingsSpanOptions(thisArg, call, options), async span => {
        runGenAiSpanStart(options, span, call);
        captureGenAiCallSite(span, instrumentedApply);
        try {
          const response = await Reflect.apply(target, thisArg, args);
          runGenAiSpanEnd(options, span, call, { response });
          return response;
        } catch (error) {
          // The error is rethrown to the caller, so we only mark the span failed and do not record it.
          span.setStatus({ code: SPAN_STATUS_ERROR, message: 'internal_error' });
          runGenAiSpanEnd(options, span, call, { error });
          throw error;
        }
      });
    },
  });
}

/**
 * Wraps a LangChain embeddings instance to create Sentry spans for `embedQuery` and `embedDocuments` calls.
 *
 * Use this in non-Node runtimes (Cloudflare, browser, etc.) where auto-instrumentation is not available.
 *
 * @example
 * ```javascript
 * import * as Sentry from '@sentry/cloudflare';
 * import { OpenAIEmbeddings } from '@langchain/openai';
 *
 * const embeddings = Sentry.instrumentLangChainEmbeddings(
 *   new OpenAIEmbeddings({ model: 'text-embedding-3-small' })
 * );
 *
 * await embeddings.embedQuery('Hello world');
 * await embeddings.embedDocuments(['doc1', 'doc2']);
 * ```
 */
export function instrumentLangChainEmbeddings<T extends object>(instance: T, options?: LangChainOptions): T {
  const embeddingsInstance = instance as Record<string, unknown>;

  if (typeof embeddingsInstance.embedQuery === 'function') {
    embeddingsInstance.embedQuery = instrumentEmbeddingMethod(
      embeddingsInstance.embedQuery as (...args: unknown[]) => Promise<unknown>,
      options,
    );
  }

  if (typeof embeddingsInstance.embedDocuments === 'function') {
    embeddingsInstance.embedDocuments = instrumentEmbeddingMethod(
      embeddingsInstance.embedDocuments as (...args: unknown[]) => Promise<unknown>,
      options,
    );
  }

  return instance;
}
