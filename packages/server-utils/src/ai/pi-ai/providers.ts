import { SENTRY_OP, SENTRY_ORIGIN } from '@sentry/conventions/attributes';
import { _INTERNAL_shouldSkipAiProviderWrapping, getActiveSpan, spanToJSON } from '@sentry/core';
import { TANSTACK_AI_ORIGIN } from '../tanstack-ai/constants';
import { getGenAiSpanOp } from '../core/utils';
import { PI_AI_ORIGIN } from './constants';

/**
 * Whether the active span is a pi-ai `chat` span, which means a provider SDK call being made is pi-ai
 * sending its request.
 */
export function isInsidePiAiSpan(): boolean {
  const span = getActiveSpan();
  return !!span && spanToJSON(span).attributes[SENTRY_ORIGIN] === PI_AI_ORIGIN;
}

/**
 * Whether the active span is a TanStack AI `chat` span, which is active only while the adapter talks
 * to the provider. A provider call in a tool has the `execute_tool` span active, so it keeps its span.
 */
function isInsideTanstackAIChatSpan(): boolean {
  const span = getActiveSpan();
  if (!span) {
    return false;
  }
  const { attributes } = spanToJSON(span);
  return attributes[SENTRY_ORIGIN] === TANSTACK_AI_ORIGIN && attributes[SENTRY_OP] === getGenAiSpanOp('chat');
}

/**
 * Whether a provider integration should leave a call alone, because the integration driving the SDK
 * reports it. LangChain and Vercel AI mark the providers they drive as skipped; pi-ai and TanStack AI
 * are detected per request, by their active span.
 */
export function shouldSkipAiProviderSpan(integrationName: string): boolean {
  return _INTERNAL_shouldSkipAiProviderWrapping(integrationName) || isInsidePiAiSpan() || isInsideTanstackAIChatSpan();
}
