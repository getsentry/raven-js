import { URL_PATH } from '@sentry/conventions/attributes';
import { DB_QUERY } from '@sentry/conventions/op';
import { expect, test } from '@playwright/test';
import { collectStreamedSpansUntilSegment, getSpanOp, waitForError } from '@sentry-internal/test-utils';
import { isViteServer, NITRO_ONLY } from './isViteServer';
import { DB_ORIGIN, DB_SYSTEM_NAME, RUNTIME } from './runtime';

test.skip(isViteServer, NITRO_ONLY);

// `@sentry/cloudflare` does not capture D1 errors, so the error hook of Nitro captures them on Cloudflare. The D1
// error has a `cause`, so the event links the errors with an `exception_id`.
const DB_ERROR_MECHANISM =
  RUNTIME === 'cloudflare'
    ? { handled: false, type: 'auto.function.nuxt.nitro', exception_id: 0 }
    : { handled: false, type: 'auto.db.nuxt' };

function collectRequestSpans() {
  return collectStreamedSpansUntilSegment(
    'nuxt-4',
    span => span.attributes[URL_PATH]?.value === '/api/db-test',
    span => getSpanOp(span) === DB_QUERY,
  );
}

async function collectDbSpans() {
  const spans = await collectRequestSpans();
  const rootSpan = spans.find(span => span.is_segment && span.attributes[URL_PATH]?.value === '/api/db-test');

  return spans.filter(span => span.trace_id === rootSpan?.trace_id && getSpanOp(span) === DB_QUERY);
}

test.describe('database integration', () => {
  test('captures db.prepare().get() span', async ({ request }) => {
    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=prepare-get');

    const dbSpans = await dbSpansPromise;
    const dbSpan = dbSpans.find(span => span.name === 'SELECT users');

    // On Cloudflare, `@sentry/cloudflare` and the database instrumentation of `@sentry/nuxt` must not both create a
    // span for the same D1 query.
    expect(dbSpans.filter(span => span.name === 'SELECT users')).toHaveLength(1);
    expect(dbSpan?.status).toBe('ok');
    expect(dbSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT users' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM users WHERE id = ?' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      ...(RUNTIME !== 'cloudflare' && { 'db.namespace': { type: 'string', value: 'db.sqlite' } }),
      'sentry.op': { type: 'string', value: 'db.query' },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('captures db.prepare().all() span', async ({ request }) => {
    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=prepare-all');

    const dbSpan = (await dbSpansPromise).find(span => span.name === 'SELECT products');

    expect(dbSpan).toBeDefined();
    expect(dbSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT products' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM products WHERE price > ?' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('captures db.prepare().run() span', async ({ request }) => {
    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=prepare-run');

    const dbSpan = (await dbSpansPromise).find(span => span.name === 'INSERT orders');

    expect(dbSpan).toBeDefined();
    expect(dbSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'INSERT orders' },
      'db.query.text': { type: 'string', value: 'INSERT INTO orders (customer, amount) VALUES (?, ?)' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('captures db.prepare().bind().all() span', async ({ request }) => {
    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=prepare-bind');

    const dbSpan = (await dbSpansPromise).find(span => span.name === 'SELECT items');

    expect(dbSpan).toBeDefined();
    expect(dbSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT items' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM items WHERE category = ?' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('captures db.sql template tag span', async ({ request }) => {
    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=sql');

    const dbSpan = (await dbSpansPromise).find(span => span.name === 'INSERT messages');

    expect(dbSpan).toBeDefined();
    expect(dbSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'INSERT messages' },
      'db.query.text': {
        type: 'string',
        value: 'INSERT INTO messages (content, created_at) VALUES (?, ?)',
      },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('captures db.exec() span', async ({ request }) => {
    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=exec');

    const dbSpans = await dbSpansPromise;
    const insertSpan = dbSpans.find(span => span.name === 'INSERT exec_logs');

    expect(insertSpan).toBeDefined();
    expect(insertSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'INSERT exec_logs' },
      'db.query.text': { type: 'string', value: `INSERT INTO exec_logs (message, level) VALUES (?, ?)` },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });

    // DDL statements are summarized as `{operation} {table}` as well, with the statement on the attribute
    expect(dbSpans.find(span => span.name === 'DROP TABLE exec_logs')?.attributes).toMatchObject({
      'db.query.text': { type: 'string', value: 'DROP TABLE IF EXISTS exec_logs' },
    });
    expect(dbSpans.find(span => span.name === 'CREATE TABLE exec_logs')?.attributes).toMatchObject({
      'db.query.text': {
        type: 'string',
        value: 'CREATE TABLE exec_logs (id INTEGER PRIMARY KEY, message TEXT, level TEXT)',
      },
    });
  });

  test('captures database error and marks span as failed', async ({ request }) => {
    const errorPromise = waitForError('nuxt-4', errorEvent => {
      return !!errorEvent?.exception?.values?.some(
        value => value.mechanism?.type === DB_ERROR_MECHANISM.type && value.value?.includes('no such table'),
      );
    });

    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=error').catch(() => {
      // Expected to fail
    });

    const [error, dbSpans] = await Promise.all([errorPromise, dbSpansPromise]);

    const dbException = error.exception?.values?.find(value => value.mechanism?.type === DB_ERROR_MECHANISM.type);

    expect(dbException).toBeDefined();
    expect(dbException?.value).toContain('no such table');
    expect(dbException?.mechanism).toEqual(DB_ERROR_MECHANISM);

    const dbSpan = dbSpans.find(span => span.name === 'SELECT nonexistent_table');

    expect(dbSpan).toBeDefined();
    expect(dbSpan?.status).toBe('error');
    expect(dbSpan?.attributes).toMatchObject({
      'db.query.summary': { type: 'string', value: 'SELECT nonexistent_table' },
      'db.query.text': { type: 'string', value: 'SELECT * FROM nonexistent_table WHERE invalid_column = ?' },
      'db.system.name': { type: 'string', value: DB_SYSTEM_NAME },
      'sentry.origin': { type: 'string', value: DB_ORIGIN },
    });
  });

  test('captures breadcrumb for db.exec() queries', async ({ request }) => {
    const errorPromise = waitForError('nuxt-4', errorEvent => {
      return !!errorEvent?.exception?.values?.some(
        value => value.mechanism?.type === DB_ERROR_MECHANISM.type && value.value?.includes('no such table'),
      );
    });

    await request.get('/api/db-test?method=error').catch(() => {
      // Expected to fail
    });

    const error = await errorPromise;

    const dbBreadcrumb = error.breadcrumbs?.find(
      breadcrumb => breadcrumb.category === 'query' && breadcrumb.message?.includes('INSERT INTO error_logs'),
    );

    expect(dbBreadcrumb).toBeDefined();
    expect(dbBreadcrumb?.message).toBe(`INSERT INTO error_logs (message, level) VALUES (?, ?)`);
    expect(dbBreadcrumb?.data).toMatchObject(
      RUNTIME === 'cloudflare'
        ? { 'db.operation.name': 'exec' }
        : { 'db.query.text': `INSERT INTO error_logs (message, level) VALUES (?, ?)` },
    );
  });

  test('multiple database operations in single request create multiple spans', async ({ request }) => {
    const dbSpansPromise = collectDbSpans();

    await request.get('/api/db-test?method=prepare-get');

    const dbSpans = await dbSpansPromise;

    expect(dbSpans.length).toBeGreaterThanOrEqual(1);
    expect(dbSpans.every(span => !span.is_segment)).toBe(true);
  });

  test('makes each db.query span a child of the request root span', async ({ request }) => {
    const spansPromise = collectRequestSpans();

    await request.get('/api/db-test?method=prepare-get');

    const spans = await spansPromise;
    const rootSpan = spans.find(span => span.is_segment);
    const dbSpans = spans.filter(span => getSpanOp(span) === DB_QUERY);
    const parentSpanIds = new Set(dbSpans.map(span => span.parent_span_id));

    expect(parentSpanIds).toEqual(new Set([rootSpan?.span_id]));
  });
});
