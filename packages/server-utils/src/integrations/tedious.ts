// The `@sentry/conventions` db/net attribute keys are deprecated (superseded by newer semconv), but we
// emit them deliberately to preserve parity with what `@opentelemetry/instrumentation-tedious` produced.
/* oxlint-disable typescript/no-deprecated */

import { EventEmitter } from 'node:events';
import * as diagnosticsChannel from '../utils/diagnosticsChannel';
import type { IntegrationFn, SpanAttributes } from '@sentry/core';
import {
  defineIntegration,
  getClient,
  hasSpanStreamingEnabled,
  SPAN_STATUS_ERROR,
  startInactiveSpan,
} from '@sentry/core';
import {
  DB_NAMESPACE,
  DB_OPERATION_NAME,
  DB_QUERY_SUMMARY,
  DB_QUERY_TEXT,
  DB_RESPONSE_RETURNED_ROWS,
  DB_SYSTEM_NAME,
  DB_USER,
  SENTRY_KIND,
  SENTRY_OP,
  SERVER_ADDRESS,
  SERVER_PORT,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';
import type { OrchestrionChannelContext } from '../orchestrion/types';
import { CHANNELS } from '../orchestrion/channels';
import { tediousModuleNames } from '../orchestrion/config/tedious';
import { invokeOrchestrionInstrumentation } from '../orchestrion/instrumentation';
import { getSqlQueryAttributes } from '../utils/sql';

// NOTE: this uses the same name as the OTel integration by design. When orchestrion injection is active,
// `_init` swaps the OTel `Tedious` integration out of the defaults and appends this one (matched by name).
const INTEGRATION_NAME = 'Tedious' as const;
const ORIGIN = 'auto.db.tedious';

// OTel db/net semantic-convention values/keys not exported by `@sentry/conventions`, inlined to match
// what `@opentelemetry/instrumentation-tedious` emitted.
const DB_SYSTEM_VALUE_MSSQL = 'mssql';
const ATTR_DB_SQL_TABLE = 'db.sql.table';

// Tracks the connection's active database (updated on `databaseChange`), read into `db.namespace` when a query
// runs. Mirrors the `CURRENT_DATABASE` symbol the vendored OTel instrumentation stashed on the connection.
const currentDatabaseSymbol = Symbol('sentry.orchestrion.tedious.current-database');

type UnknownFunction = (...args: unknown[]) => unknown;

interface TediousConnectionConfig {
  server?: string;
  userName?: string;
  authentication?: { options?: { userName?: string } };
  options?: { database?: string; port?: number };
}

interface TediousConnection extends EventEmitter {
  config?: TediousConnectionConfig;
  [currentDatabaseSymbol]?: string;
}

interface TediousRequest extends EventEmitter {
  sqlTextOrProcedure?: string;
  callback?: UnknownFunction;
  table?: string;
  parametersByName?: Record<string, { value?: unknown } | undefined>;
}

/** Context orchestrion attaches to the query channels (wrapping the `Connection` request methods). */
interface TediousQueryChannelContext extends OrchestrionChannelContext {
  // `arguments[0]` is the `Request` (or `BulkLoad` for `execBulkLoad`), both `EventEmitter`s.
  arguments: [TediousRequest?, ...unknown[]];
  self?: TediousConnection;
}

/** Context orchestrion attaches to the `Connection.connect` channel. */
interface TediousConnectChannelContext extends OrchestrionChannelContext {
  self?: TediousConnection;
}

// Used both to seed the initial database and as the `databaseChange` listener, where `this` is the
// connection (a non-arrow listener). Keeping one shared reference lets `removeListener` find it again.
function setDatabase(this: TediousConnection, databaseName: string | undefined): void {
  Object.defineProperty(this, currentDatabaseSymbol, { value: databaseName, writable: true, configurable: true });
}

// The `end` cleanup listener, where `this` is the connection (a non-arrow listener). Named (like
// `setDatabase`) so repeated `connect` calls can `removeListener` it rather than accumulate anonymous ones.
function removeDatabaseListener(this: TediousConnection): void {
  this.removeListener('databaseChange', setDatabase);
}

function subscribeConnect(): void {
  diagnosticsChannel.tracingChannel(CHANNELS.TEDIOUS_CONNECT).start.subscribe(message => {
    const connection = (message as TediousConnectChannelContext).self;
    if (!connection) {
      return;
    }

    setDatabase.call(connection, connection.config?.options?.database);

    // Remove first in case `connect` runs more than once on the same connection, so neither listener
    // accumulates across reconnects.
    connection.removeListener('databaseChange', setDatabase);
    connection.on('databaseChange', setDatabase);
    connection.removeListener('end', removeDatabaseListener);
    connection.once('end', removeDatabaseListener);
  });
}

function subscribeQuery(channelName: string, operation: string): void {
  diagnosticsChannel.tracingChannel(channelName).start.subscribe(message => {
    const data = message as TediousQueryChannelContext;
    const connection = data.self;
    const request = data.arguments[0];

    // The vendored instrumentation only traced when the first argument is an `EventEmitter` (a `Request`
    // or `BulkLoad`); anything else is left untouched.
    if (!connection || !(request instanceof EventEmitter)) {
      return;
    }

    let procCount = 0;
    let statementCount = 0;
    const incrementStatementCount = (): void => {
      statementCount++;
    };
    const incrementProcCount = (): void => {
      procCount++;
    };
    let returnedRows = 0;
    const countReturnedRow = (): void => {
      returnedRows++;
    };

    const databaseName = connection[currentDatabaseSymbol];
    const sql = extractSql(request);
    const queryAttributes = getSqlQueryAttributes(sql, 'mssql');
    if (operation === 'callProcedure') {
      // `sql` is the procedure name here rather than a statement, so there is nothing to summarize.
      queryAttributes[DB_QUERY_SUMMARY] = undefined;
      queryAttributes[DB_OPERATION_NAME] = undefined;
    }

    const attributes: SpanAttributes = {
      [SENTRY_OP]: DB,
      [SENTRY_KIND]: 'client',
      [SENTRY_ORIGIN]: ORIGIN,
      [DB_SYSTEM_NAME]: DB_SYSTEM_VALUE_MSSQL,
      [DB_NAMESPACE]: databaseName,
      // `>=4` uses the `authentication` object; older versions expose `userName` directly.
      [DB_USER]: connection.config?.userName ?? connection.config?.authentication?.options?.userName,
      ...queryAttributes,
      [ATTR_DB_SQL_TABLE]: request.table,
      [SERVER_ADDRESS]: connection.config?.server,
      [SERVER_PORT]: connection.config?.options?.port,
    };

    // Not `getSqlSpanName`: bulk loads and procedure calls carry no statement, and naming them
    // after the operation (`execBulkLoad <table>`, `callProcedure <name>`) says more than the
    // namespace or db system it would fall back to.
    const client = getClient();

    const span = startInactiveSpan({
      name:
        client && hasSpanStreamingEnabled(client)
          ? queryAttributes[DB_QUERY_SUMMARY] ||
            getLowCardinalitySecondarySpanName(operation, databaseName, sql, request.table)
          : queryAttributes[DB_QUERY_TEXT] || getSecondarySpanName(operation, databaseName, request.table),
      attributes,
      onlyIfParent: true,
    });

    const endSpan = once((err?: { message?: string }): void => {
      request.removeListener('done', incrementStatementCount);
      request.removeListener('doneInProc', incrementStatementCount);
      request.removeListener('doneProc', incrementProcCount);
      request.removeListener('row', countReturnedRow);
      request.removeListener('error', endSpan);
      connection.removeListener('end', endSpan);

      span.setAttribute('tedious.procedure_count', procCount);
      span.setAttribute('tedious.statement_count', statementCount);
      if (err) {
        span.setStatus({ code: SPAN_STATUS_ERROR, message: err.message });
      }

      span.end();
    });

    request.on('done', incrementStatementCount);
    request.on('doneInProc', incrementStatementCount);
    request.on('doneProc', incrementProcCount);
    request.on('row', countReturnedRow);
    request.once('error', endSpan);
    connection.on('end', endSpan);

    // tedious invokes `request.callback` when the request settles (passing the error, if any). Wrapping it
    // here (at `start`, before the method body dispatches) is the completion signal. A failed non-preparing
    // request reports its error only through this callback, not via an `'error'` event.
    if (typeof request.callback === 'function') {
      const originalCallback = request.callback;
      request.callback = function (this: unknown, ...args: unknown[]): unknown {
        const [err] = args;
        // Not the callback's `rowCount`: it also counts the rows a write affected.
        if (!err && operation !== 'execBulkLoad' && operation !== 'prepare') {
          span.setAttribute(DB_RESPONSE_RETURNED_ROWS, returnedRows);
        }
        endSpan(err as { message?: string } | undefined);

        return originalCallback.apply(this, args);
      };
    }
  });
}

function extractSql(request: TediousRequest): string | undefined {
  // Required for <11.0.9: the SQL for a prepared statement is carried in the `stmt` parameter.
  if (request.sqlTextOrProcedure === 'sp_prepare' && request.parametersByName?.stmt?.value != null) {
    const value = request.parametersByName.stmt.value;

    return typeof value === 'string' ? value : undefined;
  }

  return request.sqlTextOrProcedure;
}

/**
 * Get a secondary span name for static trace lifecycle (not strictly adhering to sentry-convention span names)
 */
function getSecondarySpanName(operation: string, db: string | undefined, bulkLoadTable: string | undefined): string {
  if (operation === 'execBulkLoad' && bulkLoadTable && db) {
    return `${operation} ${bulkLoadTable} ${db}`;
  }
  // Avoid `sql` in the general case because of its high cardinality.
  return db ? `${operation} ${db}` : operation;
}

function getLowCardinalitySecondarySpanName(
  operation: string,
  db: string | undefined,
  sql: string | undefined,
  bulkLoadTable: string | undefined,
): string {
  if (operation === 'execBulkLoad' && bulkLoadTable) {
    return `${operation} ${bulkLoadTable}`;
  }
  if (operation === 'callProcedure' && sql) {
    // `sql` refers to the procedure name for `callProcedure`, so it is low-cardinality in this case.
    return `${operation} ${sql}`;
  }
  return db ? `${operation} ${db}` : operation;
}

function once<Args extends unknown[]>(fn: (...args: Args) => void): (...args: Args) => void {
  let called = false;

  return (...args: Args): void => {
    if (called) {
      return;
    }
    called = true;
    fn(...args);
  };
}

const _tediousIntegration = (() => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      invokeOrchestrionInstrumentation(client, tediousModuleNames, instrumentTedious, [], {
        requiresTracingChannelBinding: false,
      });
    },
  };
}) satisfies IntegrationFn;

function instrumentTedious(): void {
  subscribeConnect();
  subscribeQuery(CHANNELS.TEDIOUS_EXEC_SQL, 'execSql');
  subscribeQuery(CHANNELS.TEDIOUS_EXEC_SQL_BATCH, 'execSqlBatch');
  subscribeQuery(CHANNELS.TEDIOUS_CALL_PROCEDURE, 'callProcedure');
  subscribeQuery(CHANNELS.TEDIOUS_EXEC_BULK_LOAD, 'execBulkLoad');
  subscribeQuery(CHANNELS.TEDIOUS_PREPARE, 'prepare');
  subscribeQuery(CHANNELS.TEDIOUS_EXECUTE, 'execute');
}

/**
 * Diagnostics-channel-based tedious integration.
 *
 * Subscribes to the `orchestrion:tedious:*` diagnostics_channels that Sentry's code transform
 * injects into tedious's `Connection` request methods (each traced as one db span) and `Connection.connect`
 * (active-database bookkeeping). Requires the Sentry runtime hook or bundler plugin to be active.
 */
export const tediousIntegration = defineIntegration(_tediousIntegration);
