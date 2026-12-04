import * as diagnosticsChannel from '../../utils/diagnosticsChannel';
import type { IntegrationFn, SpanAttributes } from '@sentry/core';
import { defineIntegration, isObjectLike, startInactiveSpan, waitForTracingChannelBinding } from '@sentry/core';
import { getSqlQueryAttributes, getSqlSpanName } from '../../utils/sql';
import { getMysql2QueryLifecycle, subscribeMysql2DiagnosticChannels } from './mysql2-dc-subscriber';
import type { OrchestrionChannelContext } from '../../orchestrion/types';
import type { ChannelName } from '../../orchestrion/channels';
import { CHANNELS } from '../../orchestrion/channels';
import { bindTracingChannelToSpan } from '../../tracing-channel';
import { mysql2ModuleNames } from '../../orchestrion/config/mysql2';
import { invokeOrchestrionInstrumentation } from '../../orchestrion/instrumentation';
import {
  DB_NAMESPACE,
  DB_SYSTEM_NAME,
  DB_USER,
  SENTRY_KIND,
  SENTRY_OP,
  SERVER_ADDRESS,
  SERVER_PORT,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import { DB } from '@sentry/conventions/op';

const INTEGRATION_NAME = 'Mysql2' as const;
const ORIGIN = 'auto.db.mysql2';
const DB_SYSTEM_VALUE_MYSQL = 'mysql';

/**
 * The shape orchestrion's transform attaches to the tracing-channel `context`
 * object. Documented here rather than imported because orchestrion's runtime
 * doesn't export it.
 */
interface Mysql2QueryChannelContext extends OrchestrionChannelContext {
  self?: Mysql2Connection;
}

interface Mysql2ConnectionConfig {
  host?: string;
  port?: number | string;
  database?: string;
  user?: string;
  // Pool connections nest the real config one level deeper.
  connectionConfig?: Mysql2ConnectionConfig;
}

interface Mysql2Connection {
  config?: Mysql2ConnectionConfig;
}

/**
 * Diagnostics-channel-based mysql2 integration.
 *
 * Subscribes to:
 *   - the `orchestrion:mysql2:query`/`:execute` channels the code transform
 *     injects into mysql2's `query`/`execute` (mysql2 `< 3.20.0`), and
 *   - mysql2's native `node:diagnostics_channel` tracing channels
 *     (mysql2 `>= 3.20.0`), which the transform intentionally leaves alone.
 *
 * The two version ranges never overlap, so no query is double-counted. Requires the Sentry
 * runtime hook or bundler plugin to be active.
 */
function instrumentMysql2Orchestrion(): void {
  subscribeQueryChannel(CHANNELS.MYSQL2_QUERY);
  subscribeQueryChannel(CHANNELS.MYSQL2_EXECUTE);
}

function subscribeQueryChannel(channelName: ChannelName): void {
  bindTracingChannelToSpan(
    diagnosticsChannel.tracingChannel<Mysql2QueryChannelContext>(channelName),
    data => {
      const statement = getQueryText(data.arguments);
      const attributes: SpanAttributes = {
        [SENTRY_KIND]: 'client',
        [SENTRY_ORIGIN]: ORIGIN,
        [SENTRY_OP]: DB,
        [DB_SYSTEM_NAME]: DB_SYSTEM_VALUE_MYSQL,
        ...getSqlQueryAttributes(statement, 'mysql'),
        ...getConnectionAttributes(data.self?.config),
      };

      return startInactiveSpan({ name: getSqlSpanName(attributes, 'mysql2.query'), attributes, onlyIfParent: true });
    },
    getMysql2QueryLifecycle(data => getQueryText(data.arguments)),
  );
}

/**
 * Render the `db.query.text` from the wrapped call's first argument.
 */
function getQueryText(args: unknown[]): string | undefined {
  return extractSql(args[0]);
}

function extractSql(firstArg: unknown): string | undefined {
  if (typeof firstArg === 'string') {
    return firstArg;
  }
  if (isObjectLike(firstArg) && 'sql' in firstArg) {
    const sql = (firstArg as { sql?: unknown }).sql;
    return typeof sql === 'string' ? sql : undefined;
  }
  return undefined;
}

function getConnectionAttributes(config: Mysql2ConnectionConfig | undefined): SpanAttributes {
  // Pool connections nest the real config under `.connectionConfig`; single
  // connections expose it directly.
  const { host, port, database, user } = config?.connectionConfig ?? config ?? {};
  const portNumber = typeof port === 'string' ? parseInt(port, 10) : port;
  const portIsNumber = typeof portNumber === 'number' && !isNaN(portNumber);

  return {
    [DB_NAMESPACE]: database || undefined,
    [DB_USER]: user || undefined,
    // oxlint-disable-next-line typescript/no-deprecated
    [SERVER_ADDRESS]: host || undefined,
    // oxlint-disable-next-line typescript/no-deprecated
    [SERVER_PORT]: portIsNumber ? portNumber : undefined,
  };
}

const _mysql2Integration = (() => {
  return {
    name: INTEGRATION_NAME,
    setupOnce() {
      // mysql2 >= 3.20.0 native diagnostics_channel path: subscribe eagerly,
      // because they do not get an orchestrion event to indicate readiness
      if (!diagnosticsChannel.tracingChannel) {
        return;
      }
      waitForTracingChannelBinding(() => {
        subscribeMysql2DiagnosticChannels(diagnosticsChannel.tracingChannel);
      });
    },
    setup(client) {
      // mysql2 < 3.20.0 orchestrion channels, subscribe lazily
      invokeOrchestrionInstrumentation(client, mysql2ModuleNames, instrumentMysql2Orchestrion, []);
    },
  };
}) satisfies IntegrationFn;

/**
 * Diagnostics-channel-based mysql2 integration.
 *
 * Adds Sentry tracing instrumentation for the
 * [mysql2](https://www.npmjs.com/package/mysql2) library via diagnostics-channel
 * injection. See {@link instrumentMysql2} for how the two mysql2 version ranges
 * are covered.
 *
 * Known limitation vs. older OTel integration it replaced: the callback-less
 * streaming form (`connection.query(sql).on('result', ...)`) is not traced.
 * See the `mysql2` transform config for why. The callback and promise forms
 * (the common case) are fully instrumented.
 */
export const mysql2Integration = defineIntegration(_mysql2Integration);
