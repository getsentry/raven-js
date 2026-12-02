import * as SentryBrowser from '@sentry/browser';
import { version } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { init } from '../src/sdk';

describe('init', () => {
  afterEach(() => {
    SentryBrowser.getCurrentScope().setClient(undefined);
  });

  it('sets the React version (if available) in the global scope', () => {
    const setContextSpy = vi.spyOn(SentryBrowser, 'setContext');

    init({});

    expect(setContextSpy).toHaveBeenCalledTimes(1);
    expect(setContextSpy).toHaveBeenCalledWith('react', { version });
  });

  it('returns client from init', () => {
    expect(init({})).not.toBeUndefined();
  });

  it('preserves wrapper framework metadata when adding the React version', () => {
    const client = init({ _metadata: { frameworks: { nextjs: '16.0.3' } } });

    expect(client?.getSdkMetadata()?.frameworks).toEqual({ nextjs: '16.0.3', react: version });
  });
});
