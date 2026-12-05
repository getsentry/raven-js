import {
  DB_NAMESPACE,
  DB_QUERY_TEXT,
  DB_RESPONSE_RETURNED_ROWS,
  DB_SYSTEM_NAME,
  SENTRY_ORIGIN,
} from '@sentry/conventions/attributes';
import * as SentryCore from '@sentry/core';
import type * as SentryCoreServer from '@sentry/core/server';
import { flushIfServerless } from '@sentry/core/server';
import type { Database } from 'db0';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDatabasePlugin } from '../../../src/runtime/utils/instrumentDatabase';

const span = { setStatus: vi.fn(), setAttribute: vi.fn() };

vi.mock('@sentry/core/server', async importOriginal => ({
  ...(await importOriginal<typeof SentryCoreServer>()),
  flushIfServerless: vi.fn(),
}));

vi.mock('@sentry/core', async importOriginal => ({
  ...(await importOriginal<typeof SentryCore>()),
  captureException: vi.fn(),
  startSpan: vi.fn((_options, callback) => callback(span)),
}));

function createDatabase(prepare: Database['prepare']): Database {
  return { dialect: 'sqlite', prepare, sql: vi.fn(), exec: vi.fn() } as unknown as Database;
}

describe('createDatabasePlugin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('captures an error that `prepare` throws and rethrows it', () => {
    const error = new Error('no such table: missing');
    const db = createDatabase(() => {
      throw error;
    });

    createDatabasePlugin(() => db, { default: { connector: 'bun-sqlite' } });

    expect(() => db.prepare('SELECT * FROM missing')).toThrow(error);
    expect(SentryCore.startSpan).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({
          [DB_QUERY_TEXT]: 'SELECT * FROM missing',
          [DB_SYSTEM_NAME]: 'sqlite',
          [SENTRY_ORIGIN]: 'auto.db.nuxt',
        }),
      }),
      expect.any(Function),
    );
    expect(span.setStatus).toHaveBeenCalledWith({ code: SentryCore.SPAN_STATUS_ERROR, message: 'internal_error' });
    expect(SentryCore.captureException).toHaveBeenCalledWith(error, {
      mechanism: { handled: false, type: 'auto.db.nuxt' },
    });
    expect(flushIfServerless).toHaveBeenCalledTimes(1);
  });

  it('names the database system after the dialect, not the connector', async () => {
    const statement = { all: vi.fn(), get: vi.fn(), run: vi.fn(), bind: vi.fn() };
    const db = createDatabase(() => statement as unknown as ReturnType<Database['prepare']>);

    createDatabasePlugin(() => db, { default: { connector: 'bun-sqlite' } });
    await db.prepare('SELECT 1').all();

    expect(SentryCore.startSpan).toHaveBeenCalledWith(
      expect.objectContaining({
        attributes: expect.objectContaining({ [DB_SYSTEM_NAME]: 'sqlite', [DB_NAMESPACE]: 'db.sqlite' }),
      }),
      expect.any(Function),
    );
  });

  it('records the rows of statement.all()', async () => {
    const statement = {
      all: vi.fn().mockResolvedValue([{ id: 1 }, { id: 2 }]),
      get: vi.fn(),
      run: vi.fn(),
      bind: vi.fn(),
    };
    const db = createDatabase(() => statement as unknown as ReturnType<Database['prepare']>);

    createDatabasePlugin(() => db, { default: { connector: 'bun-sqlite' } });
    await db.prepare('SELECT * FROM users').all();

    expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 2);
  });

  it('records the rows of the sql template tag', async () => {
    const db = createDatabase(vi.fn());
    vi.mocked(db.sql).mockResolvedValue({ rows: [{ id: 1 }] });

    createDatabasePlugin(() => db, { default: { connector: 'bun-sqlite' } });
    await db.sql`SELECT * FROM users`;

    expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, 1);
  });

  it('records no returned rows for statement.run()', async () => {
    const statement = { all: vi.fn(), get: vi.fn(), run: vi.fn().mockResolvedValue({ success: true }), bind: vi.fn() };
    const db = createDatabase(() => statement as unknown as ReturnType<Database['prepare']>);

    createDatabasePlugin(() => db, { default: { connector: 'bun-sqlite' } });
    await db.prepare('INSERT INTO users VALUES (1)').run();

    expect(span.setAttribute).not.toHaveBeenCalled();
  });
});
