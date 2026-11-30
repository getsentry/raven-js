import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import {
  DB_NAMESPACE,
  DB_RESPONSE_RETURNED_ROWS,
  DB_SYSTEM_NAME,
  DB_USER,
  SENTRY_KIND,
  SENTRY_OP,
  SERVER_ADDRESS,
  SERVER_PORT,
  SENTRY_ORIGIN,
  DB_CONNECTION_STRING,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import type { IntegrationFn, Scope, Span, SpanAttributes } from '@sentry/core';
import { isObjectLike, bindScopeToEmitter, defineIntegration, getCurrentScope, startInactiveSpan } from '@sentry/core';
import { getSqlQueryAttributes, getSqlSpanName } from '../utils/sql';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { CHANNELS } from '../orchestrion/channels';
import { bindTracingChannelToSpan } from '../tracing-channel';
import { pgModuleNames } from '../orchestrion/config/pg';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';

// NOTE: this uses the same name as the OTel integration by design.
// When enabled, the OTel 'Postgres' integration is omitted from the default set.
const INTEGRATION_NAME = 'Postgres' as const;

// Only the query span carries an origin (the connect/pool-connect spans don't,
// so they default to 'manual').
const ORIGIN = 'auto.db.postgres';

const ATTR_PG_PLAN = 'db.postgresql.plan';
const ATTR_PG_IDLE_TIMEOUT = 'db.postgresql.idle.timeout.millis';
const ATTR_PG_MAX_CLIENT = 'db.postgresql.max.client';
const DB_SYSTEM_POSTGRESQL = 'postgresql';

// We set the `db` op and the SQL description directly here (same as mysql
// orchestrion) rather than relying on the OTel pipeline's `inferDbSpanData`
// processor, which only runs in the node SDK, so setting them here is what
// makes the spans correct on the other runtimes
//
// The user-visible span is identical to OTel: query spans are named after the
// SQL statement; connect/pool-connect spans keep these names.
const SPAN_QUERY_FALLBACK = 'pg.query';
const SPAN_CONNECT = 'pg.connect';
const SPAN_POOL_CONNECT = 'pg-pool.connect';

/**
 * The shape orchestrion's transform attaches to the tracing-channel `context`. Documented here rather
 * than imported because orchestrion's runtime doesn't export it.
 */
interface PgChannelContext extends OrchestrionChannelContext {
  // The caller's scope, captured at `start` and replayed onto a streamed `Submittable` emitter (see below).
  _sentryCallerScope?: Scope;
}

export interface PgConnectionParams {
  database?: string;
  host?: string;
  port?: number;
  user?: string;
  connectionString?: string;
}

interface PgPoolOptions extends PgConnectionParams {
  idleTimeoutMillis?: number;
  // pg-pool stores the max pool size as `max` (defaulting it to 10 in its
  // constructor). The OTel pg instrumentation reads a `maxClient` field that
  // pg-pool never sets, so its `db.postgresql.max.client` attribute is always
  // dropped; we read the real `max` so the attribute is actually populated.
  max?: number;
}

const _postgresIntegration = ((options: { ignoreConnectSpans?: boolean } = {}) => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, pgModuleNames, instrumentPostgres, [options]);
    },
  };
}) satisfies IntegrationFn;

function instrumentPostgres(options: { ignoreConnectSpans?: boolean }): void {
  bindPgQueryChannel(CHANNELS.PG_QUERY, { origin: ORIGIN, connectionString: true });

  // Connect spans, gated by `ignoreConnectSpans` (same as OTel pg).
  // `Client.prototype.connect` (pg + native)
  // and `Pool.prototype.connect` (pg-pool).
  if (!options.ignoreConnectSpans) {
    subscribeQueryLikeChannel(CHANNELS.PG_CONNECT, connectSpanOptions);
    subscribeQueryLikeChannel(CHANNELS.PGPOOL_CONNECT, poolConnectSpanOptions);
  }
}

export interface PgQuerySpanOptions {
  origin: string;
  // `db.connection_string` is deprecated in favor of `server.address`/`server.port`. Only the pg
  // integration keeps emitting it, for parity with its OTel predecessor.
  connectionString?: boolean;
}

/**
 * Query spans for a channel carrying `pg` `Client.prototype.query` calls, from `pg` itself or from
 * a copy bundled into another driver (`@neondatabase/serverless`). Only this call can return a
 * streamable `Submittable` result, so it's the only one that defers span-ending to the emitter.
 */
export function bindPgQueryChannel(channelName: string, options: PgQuerySpanOptions): void {
  subscribeQueryLikeChannel(channelName, ctx => querySpanOptions(ctx, options), { isQuery: true });
}

/**
 * Subscribe to a pg tracing-channel and manage a span across its lifecycle.
 * Shared by the query/connect/pool-connect channels. They differ only in how
 * the span's name + attributes are built (`getSpanOptions`), and whether the
 * result is a query result that can be a streamable emitter and carries a row
 * count (`isQuery`).
 */
function subscribeQueryLikeChannel(
  channelName: string,
  getSpanOptions: (ctx: PgChannelContext) => { name: string; attributes: SpanAttributes },
  { isQuery = false }: { isQuery?: boolean } = {},
): void {
  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<PgChannelContext>(channelName),
    data => {
      // Capture the caller's scope while still synchronously inside the call, for the streamed path:
      // pg dispatches a `Submittable` emitter's events outside the original async scope, so `deferSpanEnd`
      // replays this scope onto that emitter.
      data._sentryCallerScope = getCurrentScope();

      // `sentry.kind: 'client'` mirrors the OTel pg instrumentation, so the emitted
      // `sentry.kind` matches across the OTel and diagnostics-channel paths.
      const spanOptions = getSpanOptions(data);
      return startInactiveSpan({
        ...spanOptions,
        onlyIfParent: true,
        attributes: { ...spanOptions.attributes, [SENTRY_KIND]: 'client' },
      });
    },
    // `connect`/`pool-connect` resolve with a persistent `Client` (itself an
    // `EventEmitter`), which is NOT a streamed result. Deferring their span
    // to that emitter's `'end'`/`'error'` would keep it open for the whole
    // connection lifetime, so it never ends in time and is dropped. Only
    // `query` can return a streamable `Submittable`, so only it defers.
    isQuery
      ? {
          beforeSpanEnd(span, data) {
            // A streamed `Submittable` reports its rows on its own `'end'` event (see `deferSpanEnd`).
            if ('error' in data || (isObjectLike(data.result) && hasOnMethod(data.result))) {
              return;
            }
            setReturnedRows(span, data.result);
          },
          // Streamable `Submittable` (e.g. `client.query(new Query())`)
          // returns an emitter that orchestrion stores on `ctx.result` while
          // firing no async events; the query isn't done until the emitter
          // emits `'end'`/`'error'`. Defer ending to those events for that
          // path; the callback, promise, and sync-throw paths carry no
          // emitter, so the helper ends the span as usual.
          deferSpanEnd({ span, data, end }) {
            const result = data.result;
            if (!result || typeof result !== 'object' || !hasOnMethod(result)) {
              return false;
            }

            // Replay the caller's scope onto the emitter so listeners theu
            // user attaches after the call returns (and any spans they start)
            // nest under the caller, not a fresh root trace.
            const callerScope = data._sentryCallerScope;
            if (callerScope) {
              bindScopeToEmitter(result, callerScope);
            }

            result.on('error', err => end(err));
            result.on('end', (endResult?: unknown) => {
              // A `Query` ends with its full result(s). A cursor (`pg-cursor`, `pg-query-stream`) is read in
              // batches and ends with only the last batch, so its count would be wrong.
              if (!hasReadMethod(result)) {
                setReturnedRows(span, endResult);
              }
              end();
            });

            return true;
          },
        }
      : undefined,
  );
}

function querySpanOptions(
  ctx: PgChannelContext,
  { origin, connectionString }: PgQuerySpanOptions,
): { name: string; attributes: SpanAttributes } {
  const params = (ctx.self as { connectionParameters?: PgConnectionParams } | undefined)?.connectionParameters ?? {};
  const queryConfig = extractQueryConfig(ctx.arguments);
  const attributes: SpanAttributes = {
    [SENTRY_OP]: DB,
    ...(connectionString ? getPgConnectionAttributes(params) : getConnectionAttributes(params)),
    [SENTRY_ORIGIN]: origin,
    ...getSqlQueryAttributes(queryConfig?.text),
    [ATTR_PG_PLAN]: typeof queryConfig?.name === 'string' ? queryConfig.name : undefined,
  };

  return { name: getSqlSpanName(attributes, SPAN_QUERY_FALLBACK), attributes };
}

function connectSpanOptions(ctx: PgChannelContext): { name: string; attributes: SpanAttributes } {
  const params = (ctx.self as { connectionParameters?: PgConnectionParams } | undefined)?.connectionParameters ?? {};
  // No origin set -> defaults to 'manual'
  return { name: SPAN_CONNECT, attributes: { [SENTRY_OP]: DB, ...getPgConnectionAttributes(params) } };
}

function poolConnectSpanOptions(ctx: PgChannelContext): { name: string; attributes: SpanAttributes } {
  const opts = (ctx.self as { options?: PgPoolOptions } | undefined)?.options ?? {};
  return { name: SPAN_POOL_CONNECT, attributes: { [SENTRY_OP]: DB, ...getPoolConnectionAttributes(opts) } };
}

function hasOnMethod(obj: object): obj is { on: (event: string, listener: (arg?: unknown) => void) => unknown } {
  return 'on' in obj && typeof (obj as { on?: unknown }).on === 'function';
}

function hasReadMethod(obj: object): boolean {
  return 'read' in obj && typeof (obj as { read?: unknown }).read === 'function';
}

/**
 * Sets `db.response.returned_rows` from a pg-style result (`{ rowCount, rows }`), or an array of them
 * (one per statement of a multi-statement query), summed. Sets nothing when no count is known.
 */
export function setReturnedRows(span: Span, results: unknown): void {
  const counts = (Array.isArray(results) ? results : [results])
    .map(getRowCount)
    .filter((count): count is number => count !== undefined);
  if (counts.length) {
    span.setAttribute(
      DB_RESPONSE_RETURNED_ROWS,
      counts.reduce((sum, count) => sum + count, 0),
    );
  }
}

function getRowCount(result: unknown): number | undefined {
  if (!isObjectLike(result)) {
    return undefined;
  }
  const { rowCount, rows } = result as { rowCount?: unknown; rows?: unknown };
  if (typeof rowCount === 'number') {
    return rowCount;
  }
  return Array.isArray(rows) ? rows.length : undefined;
}

// `client.query(text, cb?)`, `client.query(text, values, cb?)`, and
// `client.query(configObj, cb?)` are all valid; normalize to `{ text, name }`
// (the only fields the span needs). Returns undefined for invalid args.
function extractQueryConfig(args: unknown[]): { text: string; name?: unknown } | undefined {
  const arg0 = args[0];
  if (typeof arg0 === 'string') {
    return { text: arg0 };
  }
  if (isObjectLike(arg0) && typeof (arg0 as { text?: unknown }).text === 'string') {
    const obj = arg0 as { text: string; name?: unknown };
    return { text: obj.text, name: obj.name };
  }
  return undefined;
}

/** The `db.*`/`server.*` attributes for a pg-style set of connection parameters. */
export function getConnectionAttributes(params: PgConnectionParams): SpanAttributes {
  return {
    [DB_SYSTEM_NAME]: DB_SYSTEM_POSTGRESQL,
    [DB_NAMESPACE]: params.database,
    [DB_USER]: params.user,
    [SERVER_ADDRESS]: params.host,
    [SERVER_PORT]: Number.isInteger(params.port) ? params.port : undefined,
  };
}

function getPgConnectionAttributes(params: PgConnectionParams): SpanAttributes {
  // oxlint-disable-next-line typescript/no-deprecated -- Preserve the existing attribute name.
  return { ...getConnectionAttributes(params), [DB_CONNECTION_STRING]: getConnectionString(params) };
}

function getPoolConnectionAttributes(opts: PgPoolOptions): SpanAttributes {
  let url: URL | undefined;
  try {
    url = opts.connectionString ? new URL(opts.connectionString) : undefined;
  } catch {
    url = undefined;
  }
  const database = url?.pathname.slice(1) || opts.database;
  const host = url?.hostname || opts.host;
  // Mirror OTel's `getSemanticAttributesFromPoolConnection`: prefer the URL's
  // port, but fall back to an explicit `opts.port` when the connection string
  // omits it (`Number('')` / `Number(undefined)` -> falsy).
  const port = Number(url?.port) || (Number.isInteger(opts.port) ? opts.port : undefined);
  const user = url?.username || opts.user;
  return {
    [DB_SYSTEM_NAME]: DB_SYSTEM_POSTGRESQL,
    // oxlint-disable-next-line typescript/no-deprecated -- Preserve the existing attribute name.
    [DB_CONNECTION_STRING]: getConnectionString(opts),
    [ATTR_PG_IDLE_TIMEOUT]: opts.idleTimeoutMillis,
    [ATTR_PG_MAX_CLIENT]: opts.max,
    [DB_NAMESPACE]: database,
    [SERVER_PORT]: port,
    // these two come from a url parse and slice, can be ''
    [SERVER_ADDRESS]: host || undefined,
    [DB_USER]: user || undefined,
  };
}

// Builds `postgresql://host:port/database`, masking credentials when a raw
// connection string was provided.
function getConnectionString(params: PgConnectionParams): string {
  if (params.connectionString) {
    try {
      const url = new URL(params.connectionString);
      url.username = '';
      url.password = '';
      return url.toString();
    } catch {
      return 'postgresql://localhost:5432/';
    }
  }
  const host = params.host || 'localhost';
  const port = params.port || 5432;
  const database = params.database || '';
  return `postgresql://${host}:${port}/${database}`;
}

/**
 * Diagnostics-channel-based `pg` (node-postgres) integration.
 *
 * Subscribes to the `orchestrion:pg:query`/`:connect` and
 * `orchestrion:pg-pool:connect` diagnostics_channels that Sentry's code
 * transform injects into `pg`'s `Client.prototype.query`/`connect`
 * and `pg-pool`'s `Pool.prototype.connect`. Requires the Sentry runtime
 * hook or bundler plugin to be active.
 */
export const postgresIntegration = defineIntegration(_postgresIntegration);
