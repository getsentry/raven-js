import { expect, test } from '@playwright/test';
import { collectStreamedSpans, collectStreamedSpansUntilSegment, getSpanOp } from '@sentry-internal/test-utils';
import { isViteServer, NITRO_ONLY } from './isViteServer';
import { MONGOOSE_UNSUPPORTED, RUNTIME } from './runtime';

test.skip(isViteServer, NITRO_ONLY);

// The Nuxt module auto-wires the orchestrion build-time transform, which injects
// `diagnostics_channel` publishers into these drivers as Nitro bundles them. `nuxt dev`
// has no bundle to transform, so there the drivers rely on runtime injection instead.

// Exact-match API routes keep a bare method-only segment name under h3 v1, so the
// segment is selected via its `url.path` attribute. Driver spans can flush before
// the segment, so accumulate until the segment arrives and filter by its trace.
async function collectRequestSpans(path: string) {
  const spans = await collectStreamedSpansUntilSegment('nuxt-4', span => span.attributes['url.path']?.value === path);
  const rootSpan = spans.find(span => span.is_segment && span.attributes['url.path']?.value === path);

  return spans.filter(span => span.trace_id === rootSpan?.trace_id);
}

test('Instruments ioredis automatically', async ({ baseURL }) => {
  // ioredis 5.10.x has no native channels, so dev needs runtime injection — but the dev bundle hoists
  // its import above the inlined `Sentry.init`, so it loads before injection is active. (ioredis >=5.11
  // publishes native channels and does work in dev; mysql requires its file lazily, after init.)
  test.skip(process.env.TEST_ENV === 'development', 'ioredis <5.11 loads before runtime injection is active in dev');

  const spansPromise = collectStreamedSpans('nuxt-4', spans => {
    return (
      spans.some(span => span.is_segment && span.attributes['url.path']?.value === '/api/db-ioredis') &&
      ['set', 'get'].every(operation =>
        spans.some(
          span =>
            span.attributes['sentry.origin']?.value === 'auto.db.redis' &&
            span.attributes['db.operation.name']?.value === operation,
        ),
      )
    );
  });

  const response = await fetch(`${baseURL}/api/db-ioredis`);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe('test-value');

  const spans = await spansPromise;

  const rootSpan = spans.find(span => span.is_segment);
  expect(rootSpan).toBeDefined();
  expect(getSpanOp(rootSpan!)).toBe('http.server');

  const querySpans = spans.filter(span => {
    const operation = span.attributes['db.operation.name']?.value;
    return span.attributes['sentry.origin']?.value === 'auto.db.redis' && (operation === 'set' || operation === 'get');
  });
  expect(querySpans).toHaveLength(2);
  expect(querySpans).toContainEqual(
    expect.objectContaining({
      name: 'set localhost:6379',
      status: 'ok',
      is_segment: false,
      attributes: expect.objectContaining({
        'sentry.op': { type: 'string', value: 'db.query' },
        'sentry.origin': { type: 'string', value: 'auto.db.redis' },
        'db.system.name': { type: 'string', value: 'redis' },
        'db.operation.name': { type: 'string', value: 'set' },
        'db.query.text': { type: 'string', value: 'set test-key [1 other arguments]' },
        'server.address': { type: 'string', value: 'localhost' },
        'server.port': { type: 'integer', value: 6379 },
      }),
    }),
  );
  expect(querySpans).toContainEqual(
    expect.objectContaining({
      name: 'get localhost:6379',
      status: 'ok',
      is_segment: false,
      attributes: expect.objectContaining({
        'sentry.op': { type: 'string', value: 'db.query' },
        'sentry.origin': { type: 'string', value: 'auto.db.redis' },
        'db.system.name': { type: 'string', value: 'redis' },
        'db.operation.name': { type: 'string', value: 'get' },
        'db.query.text': { type: 'string', value: 'get test-key' },
        'server.address': { type: 'string', value: 'localhost' },
        'server.port': { type: 'integer', value: 6379 },
      }),
    }),
  );
});

// The Nitro bundle force-inlines the instrumented drivers while their CommonJS dependencies and
// Node builtins stay external, and every `require()` across that boundary needs working interop.
test('Instruments mongoose automatically', async ({ baseURL }) => {
  test.skip(RUNTIME === 'cloudflare', MONGOOSE_UNSUPPORTED);

  const spansPromise = collectRequestSpans('/api/db-mongoose');

  const response = await fetch(`${baseURL}/api/db-mongoose`);
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ title: 'test-post' });

  const spans = await spansPromise;

  const rootSpan = spans.find(span => span.is_segment);
  expect(rootSpan).toBeDefined();
  expect(getSpanOp(rootSpan!)).toBe('http.server');

  const mongooseSpans = spans.filter(
    span => span.attributes['sentry.origin']?.value === 'auto.db.mongoose.native_channel',
  );
  expect(mongooseSpans).toHaveLength(2);

  const saveSpan = mongooseSpans.find(span => span.name === 'save blogposts');
  expect(saveSpan?.status).toBe('ok');
  expect(saveSpan?.is_segment).toBe(false);
  expect(saveSpan?.attributes['sentry.op']).toEqual({ type: 'string', value: 'db' });
  expect(saveSpan?.attributes['db.system.name']).toEqual({ type: 'string', value: 'mongodb' });
  expect(saveSpan?.attributes['db.namespace']).toEqual({ type: 'string', value: 'test' });
  expect(saveSpan?.attributes['db.collection.name']).toEqual({ type: 'string', value: 'blogposts' });
  expect(saveSpan?.attributes['db.operation.name']).toEqual({ type: 'string', value: 'save' });

  const findOneSpan = mongooseSpans.find(span => span.name === 'findOne blogposts');
  expect(findOneSpan?.status).toBe('ok');
  expect(findOneSpan?.is_segment).toBe(false);
  expect(findOneSpan?.attributes['sentry.op']).toEqual({ type: 'string', value: 'db' });
  expect(findOneSpan?.attributes['db.system.name']).toEqual({ type: 'string', value: 'mongodb' });
  expect(findOneSpan?.attributes['db.namespace']).toEqual({ type: 'string', value: 'test' });
  expect(findOneSpan?.attributes['db.collection.name']).toEqual({ type: 'string', value: 'blogposts' });
  expect(findOneSpan?.attributes['db.operation.name']).toEqual({ type: 'string', value: 'findOne' });
  expect(findOneSpan?.attributes['db.query.text']).toEqual({ type: 'string', value: '{"title":"?"}' });
});

test('Instruments mysql automatically', async ({ baseURL }) => {
  const spansPromise = collectStreamedSpans('nuxt-4', spans => {
    return (
      spans.some(span => span.is_segment && span.attributes['url.path']?.value === '/api/db-mysql') &&
      ['SELECT ? + ? AS solution', 'SELECT NOW()'].every(query =>
        spans.some(
          span =>
            span.attributes['sentry.origin']?.value === 'auto.db.mysql' &&
            span.attributes['db.query.text']?.value === query,
        ),
      )
    );
  });

  const response = await fetch(`${baseURL}/api/db-mysql`);
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({ status: 'ok' });

  const spans = await spansPromise;

  const rootSpan = spans.find(span => span.is_segment);
  expect(rootSpan!.attributes['sentry.sdk.name']).toEqual({ type: 'string', value: 'sentry.javascript.nuxt' });

  // Neither query has a FROM target, so the low-cardinality summary (and streamed
  // span name) is just the operation. The raw SQL stays on `db.query.text`.
  expect(spans).toContainEqual(
    expect.objectContaining({
      name: 'SELECT',
      status: 'ok',
      is_segment: false,
      attributes: expect.objectContaining({
        'sentry.op': { type: 'string', value: 'db' },
        'sentry.origin': { type: 'string', value: 'auto.db.mysql' },
        'db.system.name': { type: 'string', value: 'mysql' },
        'db.query.text': { type: 'string', value: 'SELECT ? + ? AS solution' },
        'db.query.summary': { type: 'string', value: 'SELECT' },
        'db.user': { type: 'string', value: 'root' },
        'db.connection_string': { type: 'string', value: expect.any(String) },
        'server.address': { type: 'string', value: expect.any(String) },
        'server.port': { type: 'integer', value: 3306 },
      }),
    }),
  );
  expect(spans).toContainEqual(
    expect.objectContaining({
      name: 'SELECT',
      status: 'ok',
      is_segment: false,
      attributes: expect.objectContaining({
        'sentry.op': { type: 'string', value: 'db' },
        'sentry.origin': { type: 'string', value: 'auto.db.mysql' },
        'db.system.name': { type: 'string', value: 'mysql' },
        'db.query.text': { type: 'string', value: 'SELECT NOW()' },
        'db.query.summary': { type: 'string', value: 'SELECT' },
        'db.user': { type: 'string', value: 'root' },
        'db.connection_string': { type: 'string', value: expect.any(String) },
        'server.address': { type: 'string', value: expect.any(String) },
        'server.port': { type: 'integer', value: 3306 },
      }),
    }),
  );
});
