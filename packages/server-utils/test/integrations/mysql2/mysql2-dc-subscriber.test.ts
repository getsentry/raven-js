import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import { AsyncLocalStorage } from 'node:async_hooks';
import { tracingChannel } from 'node:diagnostics_channel';
import type { Scope, Span } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import {
  _INTERNAL_setSpanForScope,
  Client,
  createTransport,
  getActiveSpan,
  getAsyncContextStrategy,
  getCurrentScope,
  getDefaultCurrentScope,
  getDefaultIsolationScope,
  getMainCarrier,
  initAndBind,
  resolvedSyncPromise,
  setAsyncContextStrategy,
  spanToJSON,
  startSpan,
} from '@sentry/core';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MYSQL2_DC_CHANNEL_CONNECT,
  MYSQL2_DC_CHANNEL_EXECUTE,
  MYSQL2_DC_CHANNEL_POOL_CONNECT,
  MYSQL2_DC_CHANNEL_QUERY,
  type MySQL2TracingChannelFactory,
  subscribeMysql2DiagnosticChannels,
} from '../../../src/integrations/mysql2/mysql2-dc-subscriber';

interface TestStore {
  scope: Scope;
  isolationScope: Scope;
}

class TestClient extends Client<any> {
  public eventFromException(): PromiseLike<any> {
    return resolvedSyncPromise({});
  }
  public eventFromMessage(): PromiseLike<any> {
    return resolvedSyncPromise({});
  }
}

function initTestClient(traceLifecycle: 'static' | 'stream' = 'static'): void {
  getCurrentScope().setClient(undefined);
  initAndBind(TestClient, {
    dsn: 'https://username@domain/123',
    integrations: [],
    sendClientReports: false,
    stackParser: () => [],
    traceLifecycle,
    tracesSampleRate: 1,
    transport: () => createTransport({ recordDroppedEvent: () => undefined }, () => resolvedSyncPromise({})),
  });
}

function installTestAsyncContextStrategy(): void {
  const asyncStorage = new AsyncLocalStorage<TestStore>();

  function getScopes(): TestStore {
    return (
      asyncStorage.getStore() || {
        scope: getDefaultCurrentScope(),
        isolationScope: getDefaultIsolationScope(),
      }
    );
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

/**
 * Drives a channel's `tracePromise` inside an enclosing span and captures the span bound by the
 * subscriber. The subscriber only creates a recording span when there is an enclosing active span, so the
 * helper always establishes one and returns its id for parenting assertions.
 */
async function traceOperation(
  channelName: string,
  data: Record<string, unknown>,
  outcome: { result?: unknown; error?: Error },
): Promise<{ span: Span | undefined; childParentSpanId: string | undefined; enclosingSpanId: string | undefined }> {
  const channel = tracingChannel(channelName);
  let span: Span | undefined;
  let childParentSpanId: string | undefined;
  let enclosingSpanId: string | undefined;

  await startSpan({ name: 'enclosing' }, async enclosing => {
    enclosingSpanId = enclosing.spanContext().spanId;

    const run = channel.tracePromise(async () => {
      span = getActiveSpan();
      startSpan({ name: 'child' }, child => {
        childParentSpanId = spanToJSON(child).parent_span_id;
      });
      if (outcome.error) {
        throw outcome.error;
      }
      return outcome.result;
    }, data);

    await run.catch(() => undefined);
  });

  return { span, childParentSpanId, enclosingSpanId };
}

const factory = tracingChannel as MySQL2TracingChannelFactory;

describe('subscribeMysql2DiagnosticChannels', () => {
  let captureExceptionSpy: ReturnType<typeof vi.spyOn>;

  // The subscriber captures the async-context strategy's ALS when it binds, so the strategy must be
  // installed before we subscribe — and both must stay fixed for the file. We do that once here,
  // mirroring production where `setupOnce` subscribes a single time. Per-test we only reset the client
  // and scopes (cleared in `afterEach`), so nothing leaks between tests.
  beforeAll(() => {
    installTestAsyncContextStrategy();
    subscribeMysql2DiagnosticChannels(factory);
  });

  afterAll(() => {
    setAsyncContextStrategy(undefined);
  });

  beforeEach(() => {
    initTestClient();
    captureExceptionSpy = vi.spyOn(SentryCore, 'captureException').mockReturnValue('event-id');
  });

  afterEach(() => {
    // Reset scopes and client for a clean slate, but keep the async-context strategy the subscriber
    // bound to in `beforeAll` — wiping it would strand the ALS the subscriber captured, so no further
    // spans would be created.
    const acs = getAsyncContextStrategy(getMainCarrier());
    getMainCarrier().__SENTRY__ = undefined;
    setAsyncContextStrategy(acs);
    vi.clearAllMocks();
  });

  it('does not create a recording span when there is no enclosing active span', async () => {
    const channel = tracingChannel(MYSQL2_DC_CHANNEL_QUERY);
    let span: Span | undefined;

    await channel.tracePromise(
      async () => {
        span = getActiveSpan();
      },
      { query: 'SELECT 1' },
    );

    expect(span).toBeDefined();
    expect(span?.isRecording()).toBe(false);
  });

  describe('query channel', () => {
    it('creates a db span with stable semconv attributes', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        {
          query: 'SELECT solution FROM maths',
          database: 'test',
          serverAddress: '127.0.0.1',
          serverPort: 3306,
        },
        { result: [{ solution: 2 }] },
      );

      expect(span).toBeDefined();
      const json = spanToJSON(span!);
      expect(json.name).toBe('SELECT solution FROM maths');
      expect(json.attributes['sentry.op']).toBe('db');
      expect(json.attributes['sentry.origin']).toBe('auto.db.mysql2.native_channel');
      expect(json.attributes['db.system.name']).toBe('mysql');
      expect(json.attributes['db.operation.name']).toBe('SELECT');
      // reported regardless of trace lifecycle, even though only span streaming names the span after it
      expect(json.attributes['db.query.summary']).toBe('SELECT maths');
      expect(json.attributes['db.namespace']).toBe('test');
      expect(json.attributes['server.address']).toBe('127.0.0.1');
      expect(json.attributes['server.port']).toBe(3306);
      expect(spanToJSON(span!).end_timestamp).toBeDefined();
    });

    it('sanitizes inlined values out of db.query.text and the span name', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        // The `query` channel publishes the already-formatted SQL with values inlined.
        { query: "SELECT * FROM users WHERE email = 'a@b.com' AND age = 21" },
        { result: [] },
      );

      const json = spanToJSON(span!);
      const queryText = json.attributes['db.query.text'] as string;
      expect(queryText).toBe('SELECT * FROM users WHERE email = ? AND age = ?');
      expect(queryText).not.toContain('a@b.com');
      expect(queryText).not.toContain('21');
      // the span name is the sanitized statement too — no raw values leak there either
      expect(json.name).toBe('SELECT * FROM users WHERE email = ? AND age = ?');
    });

    it('sanitizes backslash-escaped values, which is how mysql2 inlines them', async () => {
      initTestClient('stream');

      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        // `sqlstring` escapes `'` as `\'`, so this is what the channel publishes for
        // `WHERE name = ?` with the value `O'Brien from ACME`
        { query: String.raw`SELECT * FROM users WHERE name = 'O\'Brien from ACME'` },
        { result: [] },
      );

      const json = spanToJSON(span!);
      expect(json.attributes['db.query.text']).toBe('SELECT * FROM users WHERE name = ?');
      expect(json.attributes['db.query.summary']).toBe('SELECT users');
      // `from ACME'` would otherwise read as a second table and land in the name
      expect(json.name).toBe('SELECT users');
    });

    it('sanitizes double-quoted values, which MySQL reads as string literals', async () => {
      initTestClient('stream');

      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        { query: 'SELECT * FROM users WHERE bio = "i come from Berlin and join clubs"' },
        { result: [] },
      );

      const json = spanToJSON(span!);
      expect(json.attributes['db.query.text']).toBe('SELECT * FROM users WHERE bio = ?');
      expect(json.attributes['db.query.summary']).toBe('SELECT users');
      expect(json.name).toBe('SELECT users');
    });

    it('names the span after the query summary with span streaming enabled', async () => {
      initTestClient('stream');

      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        { query: 'SELECT solution FROM maths' },
        { result: [] },
      );

      const json = spanToJSON(span!);
      expect(json.name).toBe('SELECT maths');
      expect(json.attributes['db.query.summary']).toBe('SELECT maths');
      // the statement is still reported, just not as the name
      expect(json.attributes['db.query.text']).toBe('SELECT solution FROM maths');
    });

    it('walks the name conventions when no query summary can be derived', async () => {
      initTestClient('stream');

      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        { query: '', database: 'test', serverAddress: '127.0.0.1', serverPort: 3306 },
        { result: [] },
      );

      // no summary and no operation, so `{db.namespace}` is the first template that can be filled
      const json = spanToJSON(span!);
      expect(json.name).toBe('test');
      expect(json.attributes['db.query.summary']).toBeUndefined();
    });

    it('falls back to the db system name when nothing else can be filled in', async () => {
      initTestClient('stream');

      const { span } = await traceOperation(MYSQL2_DC_CHANNEL_QUERY, { query: '' }, { result: [] });

      expect(spanToJSON(span!).name).toBe('mysql');
    });

    it('does not attach raw values to the span', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        { query: 'SELECT * FROM users WHERE id = ?', values: ['secret'] },
        { result: [] },
      );

      expect(JSON.stringify(spanToJSON(span!).attributes)).not.toContain('secret');
    });

    it.each([
      ['the rows of a read', [{ solution: 2 }, { solution: 3 }], 2],
      ['0 for a write, which returns no rows', { fieldCount: 0, affectedRows: 3, insertId: 0 }, 0],
    ])('records %s as the returned rows', async (_, result, expected) => {
      const { span } = await traceOperation(MYSQL2_DC_CHANNEL_QUERY, { query: 'SELECT 1' }, { result });

      expect(spanToJSON(span!).attributes[DB_RESPONSE_RETURNED_ROWS]).toBe(expected);
    });

    it('records no returned rows for the streamed form, which settles without a result', async () => {
      const { span } = await traceOperation(MYSQL2_DC_CHANNEL_QUERY, { query: 'SELECT 1' }, { result: undefined });

      expect(spanToJSON(span!).attributes).not.toHaveProperty(DB_RESPONSE_RETURNED_ROWS);
    });

    it('sets error status and does NOT capture an exception on failure', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        { query: 'SELECT * FROM does_not_exist' },
        { error: new Error('table missing') },
      );

      expect(spanToJSON(span!).status).toBe('error');
      expect(spanToJSON(span!).end_timestamp).toBeDefined();
      expect(captureExceptionSpy).not.toHaveBeenCalled();
    });

    it('parents the mysql2 span to the surrounding span and parents children to it', async () => {
      const { span, childParentSpanId, enclosingSpanId } = await traceOperation(
        MYSQL2_DC_CHANNEL_QUERY,
        { query: 'SELECT 1' },
        { result: [] },
      );

      expect(spanToJSON(span!).parent_span_id).toBe(enclosingSpanId);
      expect(childParentSpanId).toBe(span!.spanContext().spanId);
    });
  });

  describe('execute channel', () => {
    it('keeps `?` placeholders in db.query.text (prepared statements)', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_EXECUTE,
        { query: 'SELECT * FROM users WHERE id = ?', values: [1] },
        { result: [] },
      );

      const json = spanToJSON(span!);
      expect(json.attributes['db.query.text']).toBe('SELECT * FROM users WHERE id = ?');
      expect(json.attributes['db.operation.name']).toBe('SELECT');
    });
  });

  describe('connect channels', () => {
    it('creates a connect span without db.query.text', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_CONNECT,
        { database: 'test', serverAddress: '127.0.0.1', serverPort: 3306, user: 'root' },
        { result: undefined },
      );

      const json = spanToJSON(span!);
      expect(json.name).toBe('mysql2.connect');
      expect(json.attributes['sentry.op']).toBe('db');
      expect(json.attributes['sentry.origin']).toBe('auto.db.mysql2.native_channel');
      expect(json.attributes['db.system.name']).toBe('mysql');
      expect(json.attributes['db.namespace']).toBe('test');
      expect(json.attributes['server.address']).toBe('127.0.0.1');
      expect(json.attributes['server.port']).toBe(3306);
      expect(json.attributes['db.query.text']).toBeUndefined();
    });

    it('names the pool connect span distinctly', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_POOL_CONNECT,
        { database: 'test', serverAddress: '127.0.0.1', serverPort: 3306 },
        { result: undefined },
      );

      expect(spanToJSON(span!).name).toBe('mysql2.pool.connect');
    });

    it('omits server.port for unix-socket connections', async () => {
      const { span } = await traceOperation(
        MYSQL2_DC_CHANNEL_CONNECT,
        { database: 'test', serverAddress: '/var/run/mysqld/mysqld.sock', serverPort: undefined },
        { result: undefined },
      );

      const json = spanToJSON(span!);
      expect(json.attributes['server.address']).toBe('/var/run/mysqld/mysqld.sock');
      expect(json.attributes['server.port']).toBeUndefined();
    });
  });
});
