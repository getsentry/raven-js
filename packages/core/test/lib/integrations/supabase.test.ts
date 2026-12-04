import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as breadcrumbModule from '../../../src/breadcrumbs';
import * as exportsModule from '../../../src/exports';
import {
  extractOperation,
  getHeader,
  instrumentSupabaseClient,
  translateFiltersIntoMethods,
} from '../../../src/integrations/supabase';
import type {
  PostgRESTHeaders,
  PostgRESTQueryBuilder,
  SupabaseClientInstance,
} from '../../../src/integrations/supabase';
import { resolveDataCollectionOptions } from '../../../src/utils/data-collection/resolveDataCollectionOptions';

const tracingMocks = vi.hoisted(() => {
  const createMockSpan = () => ({
    setStatus: vi.fn(),
    setAttribute: vi.fn(),
    end: vi.fn(),
  });

  const startedSpans: Array<ReturnType<typeof createMockSpan>> = [];

  return {
    startedSpans,
    // Mirrors the real `startSpan`, which ends the span itself once the callback's promise settles.
    startSpan: vi.fn((_opts: unknown, cb: (span: unknown) => unknown) => {
      const mockSpan = createMockSpan();
      startedSpans.push(mockSpan);
      const result = cb(mockSpan);
      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        return (result as Promise<unknown>).then(
          value => {
            mockSpan.end();
            return value;
          },
          err => {
            mockSpan.end();
            throw err;
          },
        );
      }
      mockSpan.end();
      return result;
    }),
    startSpanManual: vi.fn((_opts: unknown, cb: (span: unknown, finish: () => void) => unknown) => {
      const mockSpan = createMockSpan();
      startedSpans.push(mockSpan);
      return cb(mockSpan, () => mockSpan.end());
    }),
  };
});

const currentScopesMocks = vi.hoisted(() => ({
  getClient: vi.fn(),
}));

// Mock tracing to avoid needing full SDK setup
vi.mock('../../../src/tracing', () => ({
  setHttpStatus: vi.fn(),
  SPAN_STATUS_OK: 1,
  SPAN_STATUS_ERROR: 2,
}));

vi.mock('../../../src/tracing/trace', () => ({
  startSpan: tracingMocks.startSpan,
  startSpanManual: tracingMocks.startSpanManual,
}));

vi.mock('../../../src/currentScopes', () => ({
  getClient: currentScopesMocks.getClient,
}));

type CreateMockSupabaseClientOptions = {
  method?: string;
  url?: URL | string;
  body?: unknown;
  /** Defaults to the plain-object shape used by `postgrest-js` v1. Pass a `Headers` instance to emulate v2. */
  headers?: PostgRESTHeaders;
  /** When set, configures the mocked Sentry client's `dataCollection.databaseQueryData`. Omit to leave `getClient` to the test file `beforeEach`. */
  dataCollectionDatabaseQueryData?: boolean;
  /** Defaults to `'static'`, so span names keep the full description. */
  traceLifecycle?: 'static' | 'stream';
  /** When set, the builder's `then` rejects with this value instead of resolving with `resolveWith`. */
  rejectWith?: unknown;
};

const DEFAULT_MOCK_SUPABASE_REST_URL = 'https://example.supabase.co/rest/v1/todos';

const flushPromises = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

/** Shared PATCH + query string + body shape for operation data tests. */
const MOCK_SUPABASE_PII_SCENARIO: Pick<CreateMockSupabaseClientOptions, 'method' | 'url' | 'body'> = {
  method: 'PATCH',
  url: 'https://example.supabase.co/rest/v1/users?email=eq.secret%40example.com&select=id',
  body: { full_name: 'Jane Doe', phone: '555-0100' },
};

function createMockSupabaseClient(resolveWith: unknown, options?: CreateMockSupabaseClientOptions): unknown {
  if (options?.dataCollectionDatabaseQueryData !== undefined) {
    currentScopesMocks.getClient.mockReturnValue({
      getDataCollectionOptions: () => ({ databaseQueryData: options.dataCollectionDatabaseQueryData }),
      getOptions: () => ({ traceLifecycle: options.traceLifecycle ?? 'static' }),
    } as any);
  }

  const method = options?.method ?? 'GET';
  const requestUrl =
    options?.url !== undefined
      ? options.url instanceof URL
        ? options.url
        : new URL(options.url)
      : new URL(DEFAULT_MOCK_SUPABASE_REST_URL);
  const body = options?.body;
  const headers = options?.headers ?? { 'X-Client-Info': 'supabase-js/2.0.0' };

  class MockPostgRESTFilterBuilder {
    method = method;
    headers: PostgRESTHeaders = headers;
    url = requestUrl;
    schema = 'public';
    body = body;

    then(onfulfilled?: (value: any) => any, onrejected?: (reason: any) => any): Promise<any> {
      const promise =
        options?.rejectWith !== undefined ? Promise.reject(options.rejectWith) : Promise.resolve(resolveWith);
      return promise.then(onfulfilled, onrejected);
    }
  }

  class MockPostgRESTQueryBuilder {
    select() {
      return new MockPostgRESTFilterBuilder();
    }
    insert() {
      return new MockPostgRESTFilterBuilder();
    }
    upsert() {
      return new MockPostgRESTFilterBuilder();
    }
    update() {
      return new MockPostgRESTFilterBuilder();
    }
    delete() {
      return new MockPostgRESTFilterBuilder();
    }
  }

  class MockSupabaseClient {
    auth = {
      admin: {} as any,
    } as SupabaseClientInstance['auth'];

    from(_table: string): PostgRESTQueryBuilder {
      return new MockPostgRESTQueryBuilder() as unknown as PostgRESTQueryBuilder;
    }
  }

  return new MockSupabaseClient();
}

describe('Supabase Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentScopesMocks.getClient.mockReturnValue(undefined);
    tracingMocks.startedSpans.length = 0;
  });

  describe('getHeader', () => {
    it('reads a header off a plain object', () => {
      expect(getHeader({ 'X-Client-Info': 'supabase-js/2.0.0' }, 'X-Client-Info')).toBe('supabase-js/2.0.0');
    });

    it('reads a header off a Headers instance', () => {
      expect(getHeader(new Headers({ 'X-Client-Info': 'supabase-js/2.112.0' }), 'X-Client-Info')).toBe(
        'supabase-js/2.112.0',
      );
    });

    it('looks up plain object headers case-insensitively', () => {
      expect(getHeader({ prefer: 'resolution=merge-duplicates' }, 'Prefer')).toBe('resolution=merge-duplicates');
    });

    it('returns undefined for unset headers', () => {
      expect(getHeader({ Prefer: 'count=exact' }, 'X-Client-Info')).toBeUndefined();
      expect(getHeader(new Headers({ Prefer: 'count=exact' }), 'X-Client-Info')).toBeUndefined();
      expect(getHeader(undefined, 'X-Client-Info')).toBeUndefined();
    });
  });

  describe('extractOperation', () => {
    it.each(['GET', 'QUERY'])('returns select for %s', method => {
      expect(extractOperation(method)).toBe('select');
    });

    it('returns insert for POST without resolution header', () => {
      expect(extractOperation('POST')).toBe('insert');
    });

    it('returns upsert for POST with resolution header', () => {
      expect(extractOperation('POST', { Prefer: 'resolution=merge-duplicates' })).toBe('upsert');
    });

    it('returns upsert for POST with resolution header on a Headers instance', () => {
      expect(extractOperation('POST', new Headers({ Prefer: 'resolution=merge-duplicates' }))).toBe('upsert');
    });

    it('returns update for PATCH', () => {
      expect(extractOperation('PATCH')).toBe('update');
    });

    it('returns delete for DELETE', () => {
      expect(extractOperation('DELETE')).toBe('delete');
    });
  });

  describe('translateFiltersIntoMethods', () => {
    it('returns select(*) for wildcard', () => {
      expect(translateFiltersIntoMethods('select', '*')).toBe('select(*)');
    });

    it('returns select with columns', () => {
      expect(translateFiltersIntoMethods('select', 'id,name')).toBe('select(id,name)');
    });

    it('translates eq filter', () => {
      expect(translateFiltersIntoMethods('id', 'eq.123')).toBe('eq(id, 123)');
    });
  });

  describe('instrumentPostgRESTFilterBuilder - nullish response handling', () => {
    let captureExceptionSpy: ReturnType<typeof vi.spyOn>;
    let addBreadcrumbSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      captureExceptionSpy = vi.spyOn(exportsModule, 'captureException').mockImplementation(() => '');
      addBreadcrumbSpy = vi.spyOn(breadcrumbModule, 'addBreadcrumb').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('handles undefined response without throwing', async () => {
      const client = createMockSupabaseClient(undefined);
      instrumentSupabaseClient(client);

      const builder = (client as any).from('todos');
      const result = builder.select('*');

      // This should not throw even though the response is undefined
      const res = await result;
      expect(res).toBeUndefined();
    });

    it('handles null response without throwing', async () => {
      const client = createMockSupabaseClient(null);
      instrumentSupabaseClient(client);

      const builder = (client as any).from('todos');
      const result = builder.select('*');

      const res = await result;
      expect(res).toBeNull();
    });

    it('still adds breadcrumb when response is undefined', async () => {
      const client = createMockSupabaseClient(undefined);
      instrumentSupabaseClient(client);

      const builder = (client as any).from('todos');
      await builder.select('*');

      expect(addBreadcrumbSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'supabase',
          category: 'db.select',
        }),
      );
    });

    it('does not capture exception when response is undefined', async () => {
      const client = createMockSupabaseClient(undefined);
      instrumentSupabaseClient(client);

      const builder = (client as any).from('todos');
      await builder.select('*');

      expect(captureExceptionSpy).not.toHaveBeenCalled();
    });

    it('still captures error when response has error', async () => {
      const client = createMockSupabaseClient({ status: 400, error: { message: 'Bad request', code: '400' } });
      instrumentSupabaseClient(client);

      const builder = (client as any).from('todos');
      await builder.select('*');

      expect(captureExceptionSpy).toHaveBeenCalled();
    });
  });

  describe('span lifecycle', () => {
    beforeEach(() => {
      vi.spyOn(exportsModule, 'captureException').mockImplementation(() => '');
      vi.spyOn(breadcrumbModule, 'addBreadcrumb').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('ends the PostgREST span exactly once when the query resolves', async () => {
      const client = createMockSupabaseClient({ status: 200, data: [] });
      instrumentSupabaseClient(client);

      await (client as any).from('todos').select('*');
      // Awaiting the builder settles through the `resolve` passed to `then`, before the wrapped promise chain
      // has fully unwound. Yield once so any trailing `end()` call has had a chance to run.
      await flushPromises();

      expect(tracingMocks.startedSpans).toHaveLength(1);
      expect(tracingMocks.startedSpans[0]!.end).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the rows', { status: 200, data: [{ id: 1 }, { id: 2 }] }, 2],
      ['an empty result', { status: 200, data: [] }, 0],
      ['the row of single()', { status: 200, data: { id: 1 } }, 1],
    ])('records %s as the returned rows', async (_, response, expected) => {
      const client = createMockSupabaseClient(response);
      instrumentSupabaseClient(client);

      await (client as any).from('todos').select('*');

      expect(tracingMocks.startedSpans[0]!.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, expected);
    });

    it.each([
      ['no row from maybeSingle() or a write without select()', { status: 201, data: null }],
      ['an error', { status: 400, data: [], error: { message: 'Bad request' } }],
    ])('records no returned rows for %s', async (_, response) => {
      const client = createMockSupabaseClient(response);
      instrumentSupabaseClient(client);

      await (client as any).from('todos').select('*');

      expect(tracingMocks.startedSpans[0]!.setAttribute).not.toHaveBeenCalled();
    });

    it.each([
      ['an rpc call', { url: 'https://example.supabase.co/rest/v1/rpc/tags' }],
      ['a geojson() query', { headers: { Accept: 'application/geo+json' } }],
    ])('records no returned rows for %s', async (_, options) => {
      const client = createMockSupabaseClient({ status: 200, data: ['a', 'b', 'c'] }, options);
      instrumentSupabaseClient(client);

      await (client as any).from('todos').select('*');

      expect(tracingMocks.startedSpans[0]!.setAttribute).not.toHaveBeenCalled();
    });

    it('ends the PostgREST span exactly once when the query rejects', async () => {
      const rejection = new Error('network down');
      const client = createMockSupabaseClient(undefined, { rejectWith: rejection });
      instrumentSupabaseClient(client);

      await expect((client as any).from('todos').select('*')).rejects.toBe(rejection);
      await flushPromises();

      expect(tracingMocks.startedSpans).toHaveLength(1);
      expect(tracingMocks.startedSpans[0]!.end).toHaveBeenCalledTimes(1);
    });

    it('ends the auth span exactly once', async () => {
      const client = createMockSupabaseClient(undefined) as any;
      client.auth.signInWithPassword = vi.fn(() => Promise.resolve({ data: { user: {} }, error: null }));
      instrumentSupabaseClient(client);

      await client.auth.signInWithPassword({ email: 'a@b.c', password: 'pw' });

      expect(tracingMocks.startedSpans).toHaveLength(1);
      expect(tracingMocks.startedSpans[0]!.end).toHaveBeenCalledTimes(1);
    });

    it('ends the auth span exactly once when the operation rejects', async () => {
      const client = createMockSupabaseClient(undefined) as any;
      const rejection = new Error('auth down');
      client.auth.signInWithPassword = vi.fn(() => Promise.reject(rejection));
      instrumentSupabaseClient(client);

      await expect(client.auth.signInWithPassword({ email: 'a@b.c', password: 'pw' })).rejects.toBe(rejection);

      expect(tracingMocks.startedSpans).toHaveLength(1);
      expect(tracingMocks.startedSpans[0]!.end).toHaveBeenCalledTimes(1);
    });
  });

  describe('operation data collection', () => {
    let captureExceptionSpy: ReturnType<typeof vi.spyOn>;
    let addBreadcrumbSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      captureExceptionSpy = vi.spyOn(exportsModule, 'captureException').mockImplementation(() => '');
      addBreadcrumbSpy = vi.spyOn(breadcrumbModule, 'addBreadcrumb').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('omits db.query, db.body, and breadcrumb query/body when dataCollection.databaseQueryData is false', async () => {
      const client = createMockSupabaseClient(
        { status: 200 },
        { ...MOCK_SUPABASE_PII_SCENARIO, dataCollectionDatabaseQueryData: false },
      );
      instrumentSupabaseClient(client);

      await (client as any).from('users').update({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toContain('[redacted]');
      expect(spanOptions.name).not.toContain('secret');
      expect(spanOptions.attributes['db.query']).toBeUndefined();
      expect(spanOptions.attributes['db.body']).toBeUndefined();

      const breadcrumb = addBreadcrumbSpy.mock.calls[0]![0] as { data?: unknown };
      expect(breadcrumb).not.toHaveProperty('data');
    });

    it('includes db.query, db.body, and breadcrumb query/body when dataCollection.databaseQueryData is true', async () => {
      const client = createMockSupabaseClient(
        { status: 200 },
        { ...MOCK_SUPABASE_PII_SCENARIO, dataCollectionDatabaseQueryData: true },
      );
      instrumentSupabaseClient(client);

      await (client as any).from('users').update({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toContain('eq(email, secret@example.com)');
      expect(spanOptions.attributes['db.query']).toEqual(
        expect.arrayContaining([expect.stringContaining('secret@example.com')]),
      );
      expect(spanOptions.attributes['db.body']).toEqual(
        expect.objectContaining({ full_name: 'Jane Doe', phone: '555-0100' }),
      );

      expect(addBreadcrumbSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            query: expect.any(Array),
            body: expect.objectContaining({ full_name: 'Jane Doe' }),
          }),
        }),
      );
    });

    it('includes data when sendOperationData option is set, regardless of dataCollection.databaseQueryData', async () => {
      const client = createMockSupabaseClient(
        { status: 200 },
        { ...MOCK_SUPABASE_PII_SCENARIO, dataCollectionDatabaseQueryData: false },
      );
      instrumentSupabaseClient(client, { sendOperationData: true });

      await (client as any).from('users').update({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toContain('eq(email, secret@example.com)');
      expect(spanOptions.attributes['db.query']).toEqual(
        expect.arrayContaining([expect.stringContaining('secret@example.com')]),
      );
      expect(spanOptions.attributes['db.body']).toEqual(
        expect.objectContaining({ full_name: 'Jane Doe', phone: '555-0100' }),
      );
    });

    it('sendOperationData: false takes precedence over dataCollection.databaseQueryData: true', async () => {
      const client = createMockSupabaseClient(
        { status: 200 },
        { ...MOCK_SUPABASE_PII_SCENARIO, dataCollectionDatabaseQueryData: true },
      );
      instrumentSupabaseClient(client, { sendOperationData: false });

      await (client as any).from('users').update({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toContain('[redacted]');
      expect(spanOptions.attributes['db.query']).toBeUndefined();
      expect(spanOptions.attributes['db.body']).toBeUndefined();
    });

    it('includes data when dataCollection.databaseQueryData is true', async () => {
      const resolved = resolveDataCollectionOptions({});
      currentScopesMocks.getClient.mockReturnValue({
        getDataCollectionOptions: () => resolved,
        getOptions: () => ({ traceLifecycle: 'static' }),
      } as any);

      const client = createMockSupabaseClient({ status: 200 }, { ...MOCK_SUPABASE_PII_SCENARIO });
      instrumentSupabaseClient(client);

      await (client as any).from('users').update({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toContain('eq(email, secret@example.com)');
      expect(spanOptions.attributes['db.query']).toEqual(
        expect.arrayContaining([expect.stringContaining('secret@example.com')]),
      );
      expect(spanOptions.attributes['db.body']).toEqual(
        expect.objectContaining({ full_name: 'Jane Doe', phone: '555-0100' }),
      );
    });

    it('names the span from the conventions instead of the description with span streaming enabled', async () => {
      const resolved = resolveDataCollectionOptions({ dataCollection: { databaseQueryData: true } });
      currentScopesMocks.getClient.mockReturnValue({
        getDataCollectionOptions: () => resolved,
        getOptions: () => ({ traceLifecycle: 'stream' }),
      } as any);

      const client = createMockSupabaseClient({ status: 200 }, { ...MOCK_SUPABASE_PII_SCENARIO });
      instrumentSupabaseClient(client);

      await (client as any).from('users').update({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      // `{db.operation.name} {db.collection.name}` — the description, which carries the filters, is
      // not used as the name.
      expect(spanOptions.name).toBe('update users');
      // the filters are still reported, just not as the name
      expect(spanOptions.attributes['db.query']).toEqual(
        expect.arrayContaining([expect.stringContaining('secret@example.com')]),
      );
    });

    it('redacts data when dataCollection.databaseQueryData is false', async () => {
      const resolved = resolveDataCollectionOptions({ dataCollection: { databaseQueryData: false } });
      currentScopesMocks.getClient.mockReturnValue({
        getDataCollectionOptions: () => resolved,
        getOptions: () => ({ traceLifecycle: 'static' }),
      } as any);

      const client = createMockSupabaseClient({ status: 200 }, { ...MOCK_SUPABASE_PII_SCENARIO });
      instrumentSupabaseClient(client);

      await (client as any).from('users').update({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toContain('[redacted]');
      expect(spanOptions.name).not.toContain('secret');
      expect(spanOptions.attributes['db.query']).toBeUndefined();
      expect(spanOptions.attributes['db.body']).toBeUndefined();
    });

    it('omits supabase error context query/body when data collection is off', async () => {
      const client = createMockSupabaseClient(
        { status: 400, error: { message: 'Bad request', code: '400' } },
        { ...MOCK_SUPABASE_PII_SCENARIO, dataCollectionDatabaseQueryData: false },
      );
      instrumentSupabaseClient(client);

      await (client as any).from('users').update({}).then();

      expect(captureExceptionSpy).toHaveBeenCalled();
      const scopeCallback = captureExceptionSpy.mock.calls[0]![1] as (scope: {
        addEventProcessor: (fn: (e: unknown) => unknown) => void;
        setContext: (key: string, ctx: Record<string, unknown>) => void;
      }) => unknown;
      const contexts: Record<string, Record<string, unknown>> = {};
      scopeCallback({
        addEventProcessor: () => {},
        setContext(key: string, ctx: Record<string, unknown>) {
          contexts[key] = ctx;
        },
      } as any);
      expect(contexts.supabase).toEqual({});
    });
  });

  describe('array insert body', () => {
    beforeEach(() => {
      vi.spyOn(breadcrumbModule, 'addBreadcrumb').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('includes insert(...) in span description and db.body when payload is a non-empty array', async () => {
      tracingMocks.startSpanManual.mockClear();
      const client = createMockSupabaseClient(
        { status: 200 },
        {
          method: 'POST',
          url: 'https://example.supabase.co/rest/v1/todos?columns=',
          body: [{ title: 'Test Todo' }],
          dataCollectionDatabaseQueryData: true,
        },
      );
      instrumentSupabaseClient(client);

      await (client as any).from('todos').insert({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toMatch(/^insert\(\.\.\.\)/);
      expect(spanOptions.name).toContain('from(todos)');
      expect(spanOptions.attributes['db.body']).toEqual([{ title: 'Test Todo' }]);
    });
  });

  describe.each([
    ['plain object headers', (init: Record<string, string>): PostgRESTHeaders => init],
    ['Headers instance', (init: Record<string, string>): PostgRESTHeaders => new Headers(init)],
  ])('%s', (_name, createHeaders) => {
    beforeEach(() => {
      vi.spyOn(breadcrumbModule, 'addBreadcrumb').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('sets db.sdk from X-Client-Info', async () => {
      tracingMocks.startSpanManual.mockClear();
      const client = createMockSupabaseClient(
        { status: 200 },
        { headers: createHeaders({ 'X-Client-Info': 'supabase-js/2.112.0' }) },
      );
      instrumentSupabaseClient(client);

      await (client as any).from('todos').select().then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as { attributes: Record<string, unknown> };
      expect(spanOptions.attributes['db.sdk']).toBe('supabase-js/2.112.0');
    });

    it('detects upsert from the Prefer header', async () => {
      tracingMocks.startSpanManual.mockClear();
      const client = createMockSupabaseClient(
        { status: 200 },
        {
          method: 'POST',
          body: { title: 'Test Todo' },
          headers: createHeaders({ Prefer: 'resolution=merge-duplicates' }),
        },
      );
      instrumentSupabaseClient(client);

      await (client as any).from('todos').upsert({}).then();

      const spanOptions = tracingMocks.startSpanManual.mock.calls[0]![0] as {
        name: string;
        attributes: Record<string, unknown>;
      };
      expect(spanOptions.name).toMatch(/^upsert\(\.\.\.\)/);
      expect(spanOptions.attributes['db.operation.name']).toBe('upsert');
    });
  });

  describe('onlyIfParent', () => {
    beforeEach(() => {
      vi.spyOn(exportsModule, 'captureException').mockImplementation(() => '');
      vi.spyOn(breadcrumbModule, 'addBreadcrumb').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('starts the PostgREST span with onlyIfParent so it is dropped without an active parent', async () => {
      tracingMocks.startSpanManual.mockClear();
      const client = createMockSupabaseClient({ status: 200, data: [] });
      instrumentSupabaseClient(client);

      await (client as any).from('todos').select('*').then();

      expect(tracingMocks.startSpanManual).toHaveBeenCalledWith(
        expect.objectContaining({ onlyIfParent: true }),
        expect.any(Function),
      );
    });

    it('starts the auth span with onlyIfParent so it is dropped without an active parent', async () => {
      tracingMocks.startSpanManual.mockClear();
      const client = createMockSupabaseClient(undefined) as any;
      client.auth.signInWithPassword = vi.fn(() => Promise.resolve({ data: { user: {} }, error: null }));
      instrumentSupabaseClient(client);

      await client.auth.signInWithPassword({ email: 'a@b.c', password: 'pw' });

      expect(tracingMocks.startSpanManual).toHaveBeenCalledWith(
        expect.objectContaining({ onlyIfParent: true }),
        expect.any(Function),
      );
    });
  });
});
