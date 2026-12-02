import { expect, test } from '@playwright/test';
import { waitForError, waitForMetric } from '@sentry-internal/test-utils';
import { version as nextVersion } from 'next/package.json';

test.skip(!!process.env.VINEXT, 'Next.js version injection requires a Next.js build');

test('reports the Next.js build version and running React version in the browser SDK config', async ({ page }) => {
  const configReport = waitForMetric('nextjs-16', metric => metric.name === 'sdk.config');
  const errorReport = waitForError(
    'nextjs-16',
    event => event.exception?.values?.some(value => value.value === 'first-party-error') ?? false,
  );

  await page.goto('/third-party-filter');
  await page.waitForFunction(() => '__SENTRY__' in window);
  await page.locator('#first-party-error-btn').click();

  const [metric, error] = await Promise.all([configReport, errorReport]);
  const reactVersion = error.contexts?.react?.version;
  const configPayload = metric.attributes?.['sentry.sdk_config.payload']?.value;
  expect(typeof configPayload).toBe('string');
  const payload = JSON.parse(configPayload as string);
  expect(typeof reactVersion).toBe('string');
  expect(
    payload.sdk.packages.filter(({ name }: { name: string }) => name === 'npm:next' || name === 'npm:react'),
  ).toEqual([
    { name: 'npm:next', version: nextVersion },
    { name: 'npm:react', version: reactVersion },
  ]);
  expect(payload).not.toHaveProperty('frameworks');
  expect(payload.runtime).toEqual({ name: 'browser' });
});
