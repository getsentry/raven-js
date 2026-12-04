import { context } from '@opentelemetry/api';
import type { RawAttributes, Span } from '@sentry/core';
import {
  getCapturedScopesOnSpan,
  getCurrentScope,
  getIsolationScope,
  getRootSpan,
  setCapturedScopesOnSpan,
} from '@sentry/core';
import { getScopesFromContext } from '@sentry/opentelemetry';
import { ATTR_NEXT_SPAN_TYPE } from '../nextSpanAttributes';

// The two `runHandler` types are the root spans of edge route handlers and edge API routes, which do not run inside
// a `BaseServer.handleRequest` span. Without a build-time wrapper (Turbopack) this is the only place to isolate them.
export const REQUEST_ROOT_SPAN_TYPES = new Set([
  'BaseServer.handleRequest',
  'Middleware.execute',
  'Next.request',
  'AppRouteRouteHandlers.runHandler',
  'Node.runHandler',
]);

/**
 * Forks the isolation scope for the root spans Next.js starts per request, so that request-scoped data
 * (e.g. `normalizedRequest`, the user, tags) stays isolated per request.
 */
export function maybeForkIsolationScopeForRootSpan(
  span: Span,
  spanAttributes: RawAttributes<Record<string, unknown>> | undefined,
): void {
  const spanType = spanAttributes?.[ATTR_NEXT_SPAN_TYPE];
  if (typeof spanType !== 'string' || !REQUEST_ROOT_SPAN_TYPES.has(spanType)) {
    return;
  }

  if (span !== getRootSpan(span)) {
    return;
  }

  const scopes = getCapturedScopesOnSpan(span);

  const isolationScope = (scopes.isolationScope || getIsolationScope()).clone();
  const scope = scopes.scope || getCurrentScope();

  const currentScopesPointer = getScopesFromContext(context.active());
  if (currentScopesPointer) {
    currentScopesPointer.isolationScope = isolationScope;
  }

  setCapturedScopesOnSpan(span, scope, isolationScope);
}
