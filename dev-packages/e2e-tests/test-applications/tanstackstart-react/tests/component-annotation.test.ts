import { expect, test } from '@playwright/test';

test('Annotates React components with their name and source file', async ({ page }) => {
  await page.goto('/test-middleware');

  const component = page.locator('[data-sentry-component="TestMiddleware"]');

  await expect(component).toBeVisible();
  await expect(component).toHaveAttribute('data-sentry-source-file', 'test-middleware.tsx');
});
