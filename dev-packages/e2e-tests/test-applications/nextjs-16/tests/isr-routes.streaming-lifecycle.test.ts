import { expect, test } from '@playwright/test';
import { getSpanOp, waitForStreamedSpan } from '@sentry-internal/test-utils';

const isProductionBuild = process.env.TEST_ENV === 'production' || process.env.TEST_ENV === 'prod-turbopack';

test.describe('prerendered ISR pages', () => {
  // The dev server and vinext render ISR pages for every request, so there the trace tags are fresh
  // and kept.
  test.skip(
    !isProductionBuild || !!process.env.VINEXT,
    'ISR pages are only prerendered by a production build of Next.js',
  );

  test('does not carry trace meta tags on an ISR dynamic route', async ({ page }) => {
    // Navigate to ISR page
    await page.goto('/isr-test/laptop');

    // Wait for page to be fully loaded
    await expect(page.locator('#isr-product-id')).toHaveText('laptop');

    // The shell was prerendered, and a prerender writes no trace tags
    await expect(page.locator('meta[name="sentry-trace"]')).toHaveCount(0);
    await expect(page.locator('meta[name="baggage"]')).toHaveCount(0);
  });

  test('does not carry trace meta tags on an ISR static route', async ({ page }) => {
    // Navigate to ISR static page
    await page.goto('/isr-test/static');

    // Wait for page to be fully loaded
    await expect(page.locator('#isr-static-marker')).toHaveText('static-isr');

    // The shell was prerendered, and a prerender writes no trace tags
    await expect(page.locator('meta[name="sentry-trace"]')).toHaveCount(0);
    await expect(page.locator('meta[name="baggage"]')).toHaveCount(0);
  });

  test('does not carry trace meta tags for different ISR dynamic route values', async ({ page }) => {
    // Test with 'phone' (one of the pre-generated static params)
    await page.goto('/isr-test/phone');
    await expect(page.locator('#isr-product-id')).toHaveText('phone');

    await expect(page.locator('meta[name="sentry-trace"]')).toHaveCount(0);
    await expect(page.locator('meta[name="baggage"]')).toHaveCount(0);

    // Test with 'tablet'
    await page.goto('/isr-test/tablet');
    await expect(page.locator('#isr-product-id')).toHaveText('tablet');

    await expect(page.locator('meta[name="sentry-trace"]')).toHaveCount(0);
    await expect(page.locator('meta[name="baggage"]')).toHaveCount(0);
  });

  test('carries only the cache origin on an ISR page that was prerendered again at runtime', async ({ page }) => {
    // The first visit serves the shell from the build. Once its revalidation window passed, a visit serves the stale
    // shell and makes the server prerender the page again, inside that request, with the SDK running. The visits after
    // that serve the shell from that prerender.
    await page.goto('/isr-test/runtime');
    const renderedAtBuild = await page.locator('#isr-runtime-rendered-at').textContent();

    await expect
      .poll(
        async () => {
          await page.waitForTimeout(1500);
          await page.goto('/isr-test/runtime');
          return page.locator('#isr-runtime-rendered-at').textContent();
        },
        { timeout: 30_000 },
      )
      .not.toBe(renderedAtBuild);

    await expect(page.locator('meta[name="sentry-trace"]')).toHaveCount(0);
    await expect(page.locator('meta[name="baggage"]')).toHaveCount(0);
    await expect(page.locator('meta[name="sentry-cache-origin"]')).toHaveCount(1);
  });
});

test('should create unique traces for ISR pages on each visit', async ({ page, baseURL }) => {
  test.skip(!isProductionBuild, 'ISR cache behavior requires a production build');

  const traceIds: string[] = [];
  const url = '/isr-test/laptop?test=unique-isr-traces';

  // Load the same ISR page 5 times: the cached HTML carries no trace tag, so every visit starts its own trace
  for (let i = 0; i < 5; i++) {
    const spanPromise = waitForStreamedSpan('nextjs-16', span => {
      return (
        span.name === '/isr-test/:product' &&
        getSpanOp(span) === 'pageload' &&
        span.is_segment &&
        span.attributes['url.full']?.value === new URL(url, baseURL).href
      );
    });

    if (i === 0) {
      await page.goto(url);
    } else {
      await page.reload();
    }

    const span = await spanPromise;
    const traceId = span.trace_id;

    expect(traceId).toBeDefined();
    expect(traceId).toMatch(/[a-f0-9]{32}/);
    traceIds.push(traceId!);
  }

  // Verify all 5 page loads have unique trace IDs (no trace replayed from the cached HTML)
  const uniqueTraceIds = new Set(traceIds);
  expect(uniqueTraceIds.size).toBe(5);
});

test('ISR route should be identified correctly in the route manifest', async ({ page }) => {
  const spanPromise = waitForStreamedSpan('nextjs-16', span => {
    return span.name === '/isr-test/:product' && getSpanOp(span) === 'pageload' && span.is_segment;
  });

  await page.goto('/isr-test/laptop');
  const span = await spanPromise;

  // Verify the span is properly parameterized
  expect(span.name).toBe('/isr-test/:product');
  expect(span.attributes['sentry.segment.name.source']?.value).toBe('route');
});
