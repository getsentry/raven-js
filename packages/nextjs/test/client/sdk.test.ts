// @vitest-environment jsdom
import { getCurrentScope } from '@sentry/core';
import { version } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { init } from '../../src/client';

describe('browser SDK framework metadata', () => {
  afterEach(() => {
    getCurrentScope().setClient(undefined);
    vi.unstubAllGlobals();
  });

  it.each([
    ['16.0.3', { nextjs: '16.0.3', react: version }],
    [undefined, { react: version }],
  ])('reports available framework versions with injected Next.js version %s', (nextJsVersion, frameworks) => {
    vi.stubGlobal('_sentryNextJsVersion', nextJsVersion);

    const client = init({ defaultIntegrations: false });

    expect(client?.getSdkMetadata()?.frameworks).toEqual(frameworks);
    expect(client?.getSdkMetadata()?.sdk?.name).toBe('sentry.javascript.nextjs');
  });
});
