import type { OrchestrionChannelContext } from '../../../src/orchestrion/types';
import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { tracingChannel } from 'node:diagnostics_channel';
import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import type { Client, Scope, Span } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import {
  _INTERNAL_setSpanForScope,
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  GLOBAL_OBJ,
  setAsyncContextStrategy,
} from '@sentry/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { postgresIntegration } from '../../../src/integrations/pg';
import { CHANNELS } from '../../../src/orchestrion/channels';

interface TestStore {
  scope: Scope;
  isolationScope: Scope;
}

// `bindTracingChannelToSpan` only binds (and `setupOnce` only subscribes via
// `waitForTracingChannelBinding`) when an async-context strategy exposes a
// `getTracingChannelBinding`. Install a minimal one so the channel
// subscriptions actually register in this unit-test context (no SDK `init`).
function installTestAsyncContextStrategy(): void {
  const asyncStorage = new AsyncLocalStorage<TestStore>();

  function getScopes(): TestStore {
    return asyncStorage.getStore() || { scope: getDefaultCurrentScope(), isolationScope: getDefaultIsolationScope() };
  }

  setAsyncContextStrategy({
    withScope: callback => {
      const scope = getScopes().scope.clone();
      const isolationScope = getScopes().isolationScope;
      return asyncStorage.run({ scope, isolationScope }, () => callback(scope));
    },
    withSetScope: (scope, callback) => {
      const isolationScope = getScopes().isolationScope;
      return asyncStorage.run({ scope, isolationScope }, () => callback(scope));
    },
    withIsolationScope: callback => {
      const scope = getScopes().scope;
      const isolationScope = getScopes().isolationScope.clone();
      return asyncStorage.run({ scope, isolationScope }, () => callback(isolationScope));
    },
    withSetIsolationScope: (isolationScope, callback) => {
      const scope = getScopes().scope;
      return asyncStorage.run({ scope, isolationScope }, () => callback(isolationScope));
    },
    getCurrentScope: () => getScopes().scope,
    getIsolationScope: () => getScopes().isolationScope,
    getTracingChannelBinding: () => ({
      asyncLocalStorage: asyncStorage,
      getStoreWithActiveSpan: span => {
        const scope = getScopes().scope.clone();
        const isolationScope = getScopes().isolationScope;
        _INTERNAL_setSpanForScope(scope, span);
        return { scope, isolationScope };
      },
    }),
  });
}

function makeSpan(): Span {
  return { end: vi.fn(), setStatus: vi.fn(), setAttribute: vi.fn(), setAttributes: vi.fn() } as unknown as Span;
}

describe('postgresIntegration', () => {
  let startInactiveSpanSpy: MockInstance;
  let getActiveSpanSpy: MockInstance;
  let span: Span;

  // Subscribe once for the whole file so a single subscriber handles each
  // publish (avoids accumulating duplicate subscriptions across tests). The
  // strategy must be installed first so `setup`'s `waitForTracingChannelBinding` fires synchronously.
  // Mark `pg` injected so the integration's lazy `setup` subscribes right away
  // (its normal gate — subscribe only once the module is loaded).
  beforeAll(() => {
    installTestAsyncContextStrategy();
    GLOBAL_OBJ.__SENTRY_ORCHESTRION__ = { runtime: ['pg', 'pg-pool'] };
    postgresIntegration().setup?.({ on: () => () => undefined } as unknown as Client);
  });

  afterAll(() => {
    setAsyncContextStrategy(undefined);
    delete GLOBAL_OBJ.__SENTRY_ORCHESTRION__;
  });

  beforeEach(() => {
    span = makeSpan();
    startInactiveSpanSpy = vi.spyOn(SentryCore, 'startInactiveSpan').mockReturnValue(span);
    getActiveSpanSpy = vi.spyOn(SentryCore, 'getActiveSpan').mockReturnValue({} as Span);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const CONNECTION = { database: 'tests', host: 'localhost', port: 5432, user: 'tim' };

  it('query: builds a `pg.query` span with db attributes and the orchestrion origin', async () => {
    const ctx: OrchestrionChannelContext = {
      arguments: ['SELECT * FROM "User"'],
      self: { connectionParameters: CONNECTION },
    };

    await tracingChannel(CHANNELS.PG_QUERY).tracePromise(async () => ({ rows: [] }), ctx);

    expect(startInactiveSpanSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'SELECT * FROM "User"',
        attributes: expect.objectContaining({
          'sentry.op': 'db',
          'db.system.name': 'postgresql',
          'db.namespace': 'tests',
          'db.user': 'tim',
          'server.address': 'localhost',
          'server.port': 5432,
          'db.connection_string': 'postgresql://localhost:5432/tests',
          'db.query.text': 'SELECT * FROM "User"',
          'sentry.origin': 'auto.db.postgres',
        }),
      }),
    );
    // Ended on `asyncEnd` (the full promise round-trip).
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('query: records the prepared-statement name as `db.postgresql.plan`', async () => {
    const ctx: OrchestrionChannelContext = {
      arguments: [{ name: 'select-user-by-email', text: 'SELECT * FROM "User" WHERE "email" = $1', values: ['x'] }],
      self: { connectionParameters: CONNECTION },
    };

    await tracingChannel(CHANNELS.PG_QUERY).tracePromise(async () => ({ rows: [] }), ctx);

    expect(startInactiveSpanSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'SELECT * FROM "User" WHERE "email" = $1',
        attributes: expect.objectContaining({
          'sentry.op': 'db',
          'db.query.text': 'SELECT * FROM "User" WHERE "email" = $1',
          'db.postgresql.plan': 'select-user-by-email',
          'sentry.origin': 'auto.db.postgres',
        }),
      }),
    );
  });

  it('query: sets error status and ends the span when the query rejects', async () => {
    const ctx: OrchestrionChannelContext = { arguments: ['SELECT 1'], self: { connectionParameters: CONNECTION } };

    await expect(
      tracingChannel(CHANNELS.PG_QUERY).tracePromise(async () => {
        throw new Error('boom');
      }, ctx),
    ).rejects.toThrow('boom');

    expect(span.setStatus).toHaveBeenCalledWith({ code: expect.anything(), message: 'boom' });
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  describe(DB_RESPONSE_RETURNED_ROWS, () => {
    const queryCtx = (): OrchestrionChannelContext => ({
      arguments: ['SELECT * FROM "User"'],
      self: { connectionParameters: CONNECTION },
    });

    // A result that returned rows has a `field` per column.
    const FIELDS = [{ name: 'id' }];

    it('records `rowCount` of a single result', async () => {
      await tracingChannel(CHANNELS.PG_QUERY).tracePromise(
        async () => ({ rowCount: 3, rows: [{}, {}, {}], fields: FIELDS }),
        queryCtx(),
      );

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 3);
      expect(span.end).toHaveBeenCalledTimes(1);
    });

    it('records 0 for a write without `RETURNING`, not the rows it affected', async () => {
      await tracingChannel(CHANNELS.PG_QUERY).tracePromise(
        async () => ({ command: 'UPDATE', rowCount: 4, rows: [], fields: [] }),
        queryCtx(),
      );

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 0);
    });

    it('falls back to `rows.length` when `rowCount` is not a number', async () => {
      await tracingChannel(CHANNELS.PG_QUERY).tracePromise(
        async () => ({ rowCount: null, rows: [{}, {}] }),
        queryCtx(),
      );

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 2);
    });

    it('sums the results of a multi-statement query', async () => {
      await tracingChannel(CHANNELS.PG_QUERY).tracePromise(
        async () => [
          { rowCount: 1, rows: [{}], fields: FIELDS },
          { rowCount: null, rows: [] },
          { rowCount: 4, rows: [], fields: [] },
          { rowCount: 2, rows: [{}, {}], fields: FIELDS },
        ],
        queryCtx(),
      );

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 3);
    });

    it('records the count of a callback-style query', async () => {
      await new Promise<void>(resolve => {
        tracingChannel(CHANNELS.PG_QUERY).traceCallback(
          (cb: (err: unknown, res: unknown) => void) =>
            setImmediate(() => cb(null, { rowCount: 2, rows: [{}, {}], fields: FIELDS })),
          -1,
          queryCtx(),
          undefined,
          () => resolve(),
        );
      });

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 2);
      expect(span.end).toHaveBeenCalledTimes(1);
    });

    // With a `row` listener, a `Query` hands its rows to the listener and keeps none in `rows`.
    it('records the count a streamed `Submittable` ends with', () => {
      const submittable = new EventEmitter();
      tracingChannel(CHANNELS.PG_QUERY).traceSync(() => submittable, queryCtx());

      expect(span.end).not.toHaveBeenCalled();
      submittable.emit('end', { rowCount: 7, rows: [], fields: FIELDS });

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 7);
      expect(span.end).toHaveBeenCalledTimes(1);
    });

    it('does not record the last-batch count a cursor ends with', () => {
      const cursor = Object.assign(new EventEmitter(), { read: () => undefined });
      tracingChannel(CHANNELS.PG_QUERY).traceSync(() => cursor, queryCtx());

      cursor.emit('end', { rowCount: 5, rows: [], fields: FIELDS });

      expect(span.setAttribute).not.toHaveBeenCalled();
      expect(span.end).toHaveBeenCalledTimes(1);
    });

    it('sets nothing when the result carries no count', async () => {
      await tracingChannel(CHANNELS.PG_QUERY).tracePromise(async () => undefined, queryCtx());

      expect(span.setAttribute).not.toHaveBeenCalled();
      expect(span.end).toHaveBeenCalledTimes(1);
    });

    it('sets nothing when the query fails', async () => {
      await expect(
        tracingChannel(CHANNELS.PG_QUERY).tracePromise(async () => {
          throw new Error('boom');
        }, queryCtx()),
      ).rejects.toThrow('boom');

      expect(span.setAttribute).not.toHaveBeenCalled();
    });

    it('is not recorded on connect spans', async () => {
      await tracingChannel(CHANNELS.PG_CONNECT).tracePromise(async () => ({ rowCount: 1 }), {
        arguments: [],
        self: { connectionParameters: CONNECTION },
      });

      expect(span.setAttribute).not.toHaveBeenCalled();
    });
  });

  it('connect: builds a `pg.connect` span with no origin (defaults to manual)', async () => {
    const ctx: OrchestrionChannelContext = { arguments: [], self: { connectionParameters: CONNECTION } };

    await tracingChannel(CHANNELS.PG_CONNECT).tracePromise(async () => undefined, ctx);

    expect(startInactiveSpanSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'pg.connect',
        attributes: expect.objectContaining({
          'sentry.op': 'db',
          'db.system.name': 'postgresql',
          'db.namespace': 'tests',
        }),
      }),
    );
    // Connect spans must NOT set an origin (so they default to 'manual').
    const options = startInactiveSpanSpy.mock.calls[0]![0] as { attributes: Record<string, unknown> };
    expect(options.attributes['sentry.origin']).toBeUndefined();
    expect(span.end).toHaveBeenCalledTimes(1);
  });

  it('pool connect: builds a `pg-pool.connect` span with masked connection string + pool attributes', async () => {
    const ctx: OrchestrionChannelContext = {
      arguments: [],
      self: {
        options: {
          connectionString: 'postgresql://user:secret@localhost:5494/tests',
          idleTimeoutMillis: 10_000,
          // pg-pool exposes the max pool size as `max` (not `maxClient`).
          max: 10,
        },
      },
    };

    await tracingChannel(CHANNELS.PGPOOL_CONNECT).tracePromise(async () => undefined, ctx);

    expect(startInactiveSpanSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'pg-pool.connect',
        attributes: expect.objectContaining({
          'sentry.op': 'db',
          'db.system.name': 'postgresql',
          'db.namespace': 'tests',
          'db.user': 'user',
          'server.address': 'localhost',
          'server.port': 5494,
          // Credentials masked out of the connection string.
          'db.connection_string': 'postgresql://localhost:5494/tests',
          'db.postgresql.idle.timeout.millis': 10_000,
          'db.postgresql.max.client': 10,
        }),
      }),
    );
    const options = startInactiveSpanSpy.mock.calls[0]![0] as { attributes: Record<string, unknown> };
    expect(options.attributes['sentry.origin']).toBeUndefined();
  });

  it('pool connect: falls back to the explicit `port` when the connection string omits it (OTel parity)', async () => {
    const ctx: OrchestrionChannelContext = {
      arguments: [],
      self: {
        options: {
          // No port in the connection string, but one is configured explicitly.
          connectionString: 'postgresql://user:secret@localhost/tests',
          port: 5433,
        },
      },
    };

    await tracingChannel(CHANNELS.PGPOOL_CONNECT).tracePromise(async () => undefined, ctx);

    expect(startInactiveSpanSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          'server.address': 'localhost',
          'server.port': 5433,
        }),
      }),
    );
  });

  it('does not create a recording span without an active parent span', async () => {
    getActiveSpanSpy.mockReturnValue(undefined);
    const ctx: OrchestrionChannelContext = { arguments: ['SELECT 1'], self: { connectionParameters: CONNECTION } };

    await tracingChannel(CHANNELS.PG_QUERY).tracePromise(async () => ({ rows: [] }), ctx);

    expect(startInactiveSpanSpy).toHaveBeenCalledWith(expect.objectContaining({ onlyIfParent: true }));
  });
});
