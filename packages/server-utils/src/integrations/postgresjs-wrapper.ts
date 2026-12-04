// Portable instrumentation for https://github.com/porsager/postgres
// This can be used in any environment (Node.js, Cloudflare Workers, etc.)
// without depending on OpenTelemetry module hooking.
/* eslint-disable max-lines */

import {
  addNonEnumerableProperty,
  debug,
  getActiveSpan,
  isObjectLike,
  type Span,
  type SpanAttributes,
  SPAN_STATUS_ERROR,
  startSpanManual,
} from '@sentry/core';
import { DEBUG_BUILD } from '../debug-build';
import { getSqlQueryAttributes, getSqlSpanName } from '../utils/sql';
import { setReturnedRows } from '../utils/returned-rows';
import {
  DB_NAMESPACE,
  DB_OPERATION_NAME,
  DB_QUERY_TEXT,
  DB_SYSTEM_NAME,
  SENTRY_OP,
  SENTRY_ORIGIN,
  SERVER_ADDRESS,
  SERVER_PORT,
  DB_RESPONSE_STATUS_CODE,
  ERROR_TYPE,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';

/** The callbacks postgres.js calls on a `Query` when it settles. */
export interface PostgresQuerySettlement {
  resolve?: (...args: unknown[]) => unknown;
  reject?: (...args: unknown[]) => unknown;
  // Set for `cursor()` queries.
  cursorFn?: unknown;
}

export type PostgresConnectionContext = {
  ATTR_DB_NAMESPACE?: string;
  ATTR_SERVER_ADDRESS?: string;
  ATTR_SERVER_PORT?: string;
};

export interface PostgresJsSqlInstrumentationOptions {
  /**
   * Whether to require a parent span for the instrumentation.
   * If set to true, the instrumentation will only create spans if there is a parent span
   * available in the current scope.
   * @default true
   */
  requireParentSpan?: boolean;
  /**
   * Hook to modify the span before it is started.
   * This can be used to set additional attributes or modify the span in any way.
   */
  requestHook?: (span: Span, sanitizedSqlQuery: string, postgresConnectionContext?: PostgresConnectionContext) => void;
}

const CONNECTION_CONTEXT_SYMBOL = Symbol('sentryPostgresConnectionContext');

// Use the same Symbol.for() markers as the Node.js OTel instrumentation
// so that both approaches recognize each other and prevent double-wrapping.
const INSTRUMENTED_MARKER = Symbol.for('sentry.instrumented.postgresjs');
// Marker to track if a query was created from an instrumented sql instance.
// This prevents double-spanning when both the wrapper and the Node.js Query.prototype
// fallback patch are active simultaneously.
const QUERY_FROM_INSTRUMENTED_SQL = Symbol.for('sentry.query.from.instrumented.sql');
// postgres >= 4 publishes `postgres:query` without exposing the `Query`, so the native channel
// subscriber can't read QUERY_FROM_INSTRUMENTED_SQL. It checks this marker on the active span instead.
const POSTGRESJS_WRAPPER_SPAN = Symbol.for('sentry.postgresjs.wrapper.span');

/**
 * Instruments a postgres.js `sql` instance with Sentry tracing.
 *
 * This is a portable instrumentation function that works in any environment
 * (Node.js, Cloudflare Workers, etc.) without depending on OpenTelemetry.
 *
 * @example
 * ```javascript
 * import postgres from 'postgres';
 * import * as Sentry from '@sentry/cloudflare'; // or '@sentry/deno'
 *
 * const sql = Sentry.instrumentPostgresJsSql(
 *   postgres({ host: 'localhost', database: 'mydb' })
 * );
 *
 * // All queries now create Sentry spans
 * await sql`SELECT * FROM users WHERE id = ${userId}`;
 * ```
 */
export function instrumentPostgresJsSql<T>(sql: T, options?: PostgresJsSqlInstrumentationOptions): T {
  if (!sql || typeof sql !== 'function') {
    DEBUG_BUILD && debug.warn('instrumentPostgresJsSql: provided value is not a valid postgres.js sql instance');
    return sql;
  }

  return _instrumentSqlInstance(sql, { requireParentSpan: true, ...options }) as T;
}

/**
 * Instruments a sql instance by wrapping its query execution methods.
 */
function _instrumentSqlInstance(
  sql: unknown,
  options: PostgresJsSqlInstrumentationOptions,
  parentConnectionContext?: PostgresConnectionContext,
): unknown {
  // Check if already instrumented to prevent double-wrapping
  // Using Symbol.for() ensures the marker survives proxying
  if ((sql as Record<symbol, unknown>)[INSTRUMENTED_MARKER]) {
    return sql;
  }

  // Wrap the sql function to intercept query creation
  const proxiedSql: unknown = new Proxy(sql as (...args: unknown[]) => unknown, {
    apply(target, thisArg, argumentsList: unknown[]) {
      const query = Reflect.apply(target, thisArg, argumentsList);

      if (isObjectLike(query) && 'handle' in query) {
        _wrapSingleQueryHandle(query as { handle: unknown; strings?: string[] }, proxiedSql, options);
      }

      return query;
    },
    get(target, prop) {
      const original = (target as unknown as Record<string | symbol, unknown>)[prop];

      if (typeof prop !== 'string' || typeof original !== 'function') {
        return original;
      }

      // Wrap methods that return PendingQuery objects (unsafe, file)
      if (prop === 'unsafe' || prop === 'file') {
        return _wrapQueryMethod(original as (...args: unknown[]) => unknown, target, proxiedSql, options);
      }

      // Wrap begin and reserve (not savepoint to avoid duplicate spans)
      if (prop === 'begin' || prop === 'reserve') {
        return _wrapCallbackMethod(original as (...args: unknown[]) => unknown, target, proxiedSql, options);
      }

      return original;
    },
  });

  // Use provided parent context if available, otherwise extract from sql.options
  if (parentConnectionContext) {
    (proxiedSql as Record<symbol, unknown>)[CONNECTION_CONTEXT_SYMBOL] = parentConnectionContext;
  } else {
    _attachConnectionContext(sql, proxiedSql as Record<symbol, unknown>);
  }

  // Mark both the original and proxy as instrumented to prevent double-wrapping
  (sql as Record<symbol, unknown>)[INSTRUMENTED_MARKER] = true;
  (proxiedSql as Record<symbol, unknown>)[INSTRUMENTED_MARKER] = true;

  return proxiedSql;
}

/**
 * Wraps query-returning methods (unsafe, file) to ensure their queries are instrumented.
 */
function _wrapQueryMethod(
  original: (...args: unknown[]) => unknown,
  target: unknown,
  proxiedSql: unknown,
  options: PostgresJsSqlInstrumentationOptions,
): (...args: unknown[]) => unknown {
  return function (this: unknown, ...args: unknown[]): unknown {
    const query = Reflect.apply(original, target, args);

    if (isObjectLike(query) && 'handle' in query) {
      _wrapSingleQueryHandle(query as { handle: unknown; strings?: string[] }, proxiedSql, options);
    }

    return query;
  };
}

/**
 * Wraps callback-based methods (begin, reserve) to recursively instrument Sql instances.
 * Note: These methods can also be used as tagged templates, which we pass through unchanged.
 *
 * Savepoint is not wrapped to avoid complex nested transaction instrumentation issues.
 * Queries within savepoint callbacks are still instrumented through the parent transaction's Sql instance.
 */
function _wrapCallbackMethod(
  original: (...args: unknown[]) => unknown,
  target: unknown,
  parentSqlInstance: unknown,
  options: PostgresJsSqlInstrumentationOptions,
): (...args: unknown[]) => unknown {
  return function (this: unknown, ...args: unknown[]): unknown {
    // Extract parent context to propagate to child instances
    const parentContext = (parentSqlInstance as Record<symbol, unknown>)[CONNECTION_CONTEXT_SYMBOL] as
      | PostgresConnectionContext
      | undefined;

    // Check if this is a callback-based call by verifying the last argument is a function
    const isCallbackBased = typeof args[args.length - 1] === 'function';

    if (!isCallbackBased) {
      // Not a callback-based call - could be tagged template or promise-based
      const result = Reflect.apply(original, target, args);
      // If result is a Promise (e.g., reserve() without callback), instrument the resolved Sql instance
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        return (result as Promise<unknown>).then((sqlInstance: unknown) => {
          return _instrumentSqlInstance(sqlInstance, options, parentContext);
        });
      }
      return result;
    }

    // Callback-based call: wrap the callback to instrument the Sql instance
    const callback = (args.length === 1 ? args[0] : args[1]) as (sql: unknown) => unknown;
    const wrappedCallback = function (sqlInstance: unknown): unknown {
      const instrumentedSql = _instrumentSqlInstance(sqlInstance, options, parentContext);
      return callback(instrumentedSql);
    };

    const newArgs = args.length === 1 ? [wrappedCallback] : [args[0], wrappedCallback];
    return Reflect.apply(original, target, newArgs);
  };
}

/**
 * Wraps a single query's handle method to create spans.
 */
function _wrapSingleQueryHandle(
  query: { handle: unknown; strings?: string[]; __sentryWrapped?: boolean },
  sqlInstance: unknown,
  options: PostgresJsSqlInstrumentationOptions,
): void {
  // Prevent double wrapping - check if the handle itself is already wrapped
  if ((query.handle as { __sentryWrapped?: boolean })?.__sentryWrapped) {
    return;
  }

  // Mark this query as coming from an instrumented sql instance.
  // This prevents the Node.js Query.prototype fallback patch from double-spanning.
  (query as Record<symbol, unknown>)[QUERY_FROM_INSTRUMENTED_SQL] = true;

  const originalHandle = query.handle as (...args: unknown[]) => Promise<unknown>;

  // IMPORTANT: We must replace the handle function directly, not use a Proxy,
  // because Query.then() internally calls this.handle(), which would bypass a Proxy wrapper.
  const wrappedHandle = async function (
    this: PostgresQuerySettlement & { executed?: boolean },
    ...args: unknown[]
  ): Promise<unknown> {
    // postgres.js calls handle() from then/catch/finally — only the first call executes SQL,
    // subsequent calls are no-ops (guarded by this.executed). Skip span creation for no-ops.
    if (this.executed || !_shouldCreateSpans(options)) {
      return originalHandle.apply(this, args);
    }

    const queryAttributes = getSqlQueryAttributes(_reconstructQuery(query.strings));
    const sanitizedSqlQuery = queryAttributes[DB_QUERY_TEXT] ?? '';

    const connectionContext = sqlInstance
      ? ((sqlInstance as Record<symbol, unknown>)[CONNECTION_CONTEXT_SYMBOL] as PostgresConnectionContext | undefined)
      : undefined;

    const attributes: SpanAttributes = {
      [SENTRY_OP]: DB,
      [SENTRY_ORIGIN]: 'auto.db.postgresjs',
      [DB_SYSTEM_NAME]: 'postgres',
      ...queryAttributes,
      ...(connectionContext && _getConnectionAttributes(connectionContext)),
    };

    return startSpanManual({ name: getSqlSpanName(attributes, 'postgresjs.query'), attributes }, (span: Span) => {
      addNonEnumerableProperty(span, POSTGRESJS_WRAPPER_SPAN, true);

      if (options.requestHook) {
        try {
          options.requestHook(span, sanitizedSqlQuery, connectionContext);
        } catch (e) {
          span.setAttribute('sentry.hook.error', 'requestHook failed');
          DEBUG_BUILD && debug.error('Error in requestHook for PostgresJs instrumentation:', e);
        }
      }

      _wrapQuerySettlement(this, span, queryAttributes[DB_OPERATION_NAME]);

      // Handle synchronous errors that might occur before promise is created
      try {
        return originalHandle.apply(this, args);
      } catch (e) {
        span.setStatus({
          code: SPAN_STATUS_ERROR,
          message: e instanceof Error ? e.message : 'unknown_error',
        });
        span.end();
        throw e;
      }
    });
  };

  (wrappedHandle as { __sentryWrapped?: boolean }).__sentryWrapped = true;
  query.handle = wrappedHandle;
}

/**
 * Whether `span` was started by {@link instrumentPostgresJsSql}.
 *
 * @internal Exported for the diagnostics-channel integration.
 */
export function _isPostgresJsWrapperSpan(span: Span | undefined): boolean {
  return !!span && POSTGRESJS_WRAPPER_SPAN in span;
}

/**
 * Determines whether a span should be created based on the current context.
 * If `requireParentSpan` is set to true in the options, a span will
 * only be created if there is a parent span available.
 */
function _shouldCreateSpans(options: PostgresJsSqlInstrumentationOptions): boolean {
  const hasParentSpan = getActiveSpan() !== undefined;
  return hasParentSpan || !options.requireParentSpan;
}

/**
 * Reconstructs the full SQL query from template strings with PostgreSQL placeholders.
 *
 * For sql`SELECT * FROM users WHERE id = ${123} AND name = ${'foo'}`:
 *   strings = ["SELECT * FROM users WHERE id = ", " AND name = ", ""]
 *   returns: "SELECT * FROM users WHERE id = $1 AND name = $2"
 *
 * @internal Exported for testing only
 */
export function _reconstructQuery(strings: string[] | undefined): string | undefined {
  if (!strings?.length) {
    return undefined;
  }
  if (strings.length === 1) {
    return strings[0] || undefined;
  }
  // Join template parts with PostgreSQL placeholders ($1, $2, etc.)
  return strings.reduce((acc, str, i) => (i === 0 ? str : `${acc}$${i}${str}`), '');
}

/**
 * Returns connection context attributes.
 *
 * @internal Exported for the diagnostics-channel integration.
 */
export function _getConnectionAttributes(connectionContext: PostgresConnectionContext): SpanAttributes {
  const attributes: SpanAttributes = {};

  const portNumber = connectionContext.ATTR_SERVER_PORT ? parseInt(connectionContext.ATTR_SERVER_PORT, 10) : undefined;
  const dbNamespace = connectionContext.ATTR_DB_NAMESPACE;
  const serverAddress = connectionContext.ATTR_SERVER_ADDRESS;

  if (dbNamespace) {
    attributes[DB_NAMESPACE] = dbNamespace;
  }
  if (serverAddress) {
    attributes[SERVER_ADDRESS] = serverAddress;
  }
  if (portNumber !== undefined && !isNaN(portNumber)) {
    attributes[SERVER_PORT] = portNumber;
  }

  return attributes;
}

/**
 * Builds a {@link PostgresConnectionContext} from postgres.js' parsed options
 * (which store `host`/`port` as arrays). Defaults to 'localhost'/5432.
 *
 * @internal Exported for the diagnostics-channel integration.
 */
export function _buildConnectionContext(options: {
  host?: string[];
  port?: number[];
  database?: string;
}): PostgresConnectionContext {
  const host = options.host?.[0] || 'localhost';
  const port = options.port?.[0] || 5432;
  return {
    ATTR_DB_NAMESPACE: typeof options.database === 'string' && options.database !== '' ? options.database : undefined,
    ATTR_SERVER_ADDRESS: host,
    ATTR_SERVER_PORT: String(port),
  };
}

/**
 * Wrap `query.resolve`/`query.reject` so the span ends when the query settles.
 *
 * `Query extends Promise` and `async handle()` only dispatches — its promise
 * resolves immediately, long before the query completes. postgres.js signals
 * completion by calling `this.resolve`/`this.reject`, so we own the span end
 * there. Wrapping happens at handle-start because `reject` can fire
 * synchronously during dispatch and `cursor()` reassigns both before executing.
 */
export function _wrapQuerySettlement(
  query: PostgresQuerySettlement,
  span: Span,
  operationName: string | undefined,
  onSettle?: () => void,
): void {
  const originalResolve = query.resolve;
  if (typeof originalResolve === 'function') {
    query.resolve = function (this: unknown, ...resolveArgs: unknown[]): unknown {
      onSettle?.();
      try {
        const command = (resolveArgs[0] as { command?: string } | undefined)?.command;
        // Re-set the operation name with the server-reported command, which is more reliable than the query text.
        span.setAttribute(DB_OPERATION_NAME, command || operationName);
        // A cursor resolves with only its last batch, so its count would be wrong.
        if (!query.cursorFn) {
          _setPostgresJsReturnedRows(span, resolveArgs[0]);
        }
        span.end();
      } catch (e) {
        DEBUG_BUILD && debug.error('[instrumentation:postgresjs] error ending span in resolve:', e);
      }
      return originalResolve.apply(this, resolveArgs);
    };
  }

  const originalReject = query.reject;
  if (typeof originalReject === 'function') {
    query.reject = function (this: unknown, ...rejectArgs: unknown[]): unknown {
      onSettle?.();
      try {
        const err = rejectArgs[0] as { message?: string; code?: string; name?: string } | undefined;
        span.setStatus({ code: SPAN_STATUS_ERROR, message: err?.message || 'unknown_error' });
        span.setAttribute(DB_RESPONSE_STATUS_CODE, err?.code || 'unknown');
        span.setAttribute(ERROR_TYPE, err?.name || 'unknown');
        span.end();
      } catch (e) {
        DEBUG_BUILD && debug.error('[instrumentation:postgresjs] error ending span in reject:', e);
      }
      return originalReject.apply(this, rejectArgs);
    };
  }
}

/**
 * Sets `db.response.returned_rows` from what a postgres.js query resolves with: a `Result`, or one per
 * statement for a multi-statement `simple()` query. A `Result`'s `count` is the server's count, which also
 * covers the rows `forEach()` streamed, but for a write without `RETURNING` it's the affected rows.
 *
 * @internal
 */
export function _setPostgresJsReturnedRows(span: Span, result: unknown): void {
  const results = isPostgresJsResult(result)
    ? [result]
    : Array.isArray(result) && result.length && result.every(isPostgresJsResult)
      ? result
      : undefined;
  if (results) {
    setReturnedRows(
      span,
      results.map(r => ({ rowCount: r.count, rows: r, fields: r.columns })),
    );
  }
}

// A postgres.js `Result` is the rows array, with `count`, `command` and `columns` set on it.
function isPostgresJsResult(result: unknown): result is unknown[] & { count: unknown; columns?: unknown } {
  return Array.isArray(result) && 'count' in result && 'command' in result;
}

/**
 * Extracts and stores connection context from sql.options.
 */
function _attachConnectionContext(sql: unknown, proxiedSql: Record<symbol, unknown>): void {
  const sqlInstance = sql as { options?: { host?: string[]; port?: number[]; database?: string } };
  if (!sqlInstance.options || typeof sqlInstance.options !== 'object') {
    return;
  }

  proxiedSql[CONNECTION_CONTEXT_SYMBOL] = _buildConnectionContext(sqlInstance.options);
}
