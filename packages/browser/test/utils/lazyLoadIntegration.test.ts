/**
 * @vitest-environment jsdom
 */

import type { Client } from '@sentry/core';
import { getCurrentScope, GLOBAL_OBJ } from '@sentry/core';
import { JSDOM } from 'jsdom';
import { TextDecoder, TextEncoder } from 'util';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { lazyLoadIntegration, SDK_VERSION } from '../../src';
import * as Sentry from '../../src';
import { LAZY_LOADABLE_NAMES } from '../../src/utils/lazyLoadIntegration';

const patchedEncoder = (!global.window.TextEncoder && (global.window.TextEncoder = TextEncoder)) || true;
// @ts-expect-error patch the encoder on the window, else importing JSDOM fails (deleted in afterAll)
const patchedDecoder = (!global.window.TextDecoder && (global.window.TextDecoder = TextDecoder)) || true;

const globalDocument = global.document;
const globalWindow = global.window;
const globalLocation = global.location;

describe('lazyLoadIntegration', () => {
  beforeEach(() => {
    const dom = new JSDOM('<body></body>');

    global.document = dom.window.document;
    // @ts-expect-error need to override global document
    global.window = dom.window;
    global.location = dom.window.location;
    // @ts-expect-error For testing sake
    global.Sentry = undefined;
  });

  // Reset back to previous values
  afterEach(() => {
    global.document = globalDocument;
    global.window = globalWindow;
    global.location = globalLocation;
  });

  afterAll(() => {
    // @ts-expect-error patch the encoder on the window, else importing JSDOM fails
    patchedEncoder && delete global.window.TextEncoder;
    // @ts-expect-error patch the encoder on the window, else importing JSDOM fails
    patchedDecoder && delete global.window.TextDecoder;
  });

  test('it rejects invalid name', async () => {
    // @ts-expect-error For testing sake - otherwise this bails out anyhow
    global.Sentry = Sentry;

    // @ts-expect-error we want to test this
    await expect(() => lazyLoadIntegration('invalid!!!')).rejects.toThrow('Cannot lazy load integration: invalid!!!');
  });

  test('it does not inject a script tag if integration already exists', async () => {
    // @ts-expect-error For testing sake
    global.Sentry = Sentry;

    const integration = await lazyLoadIntegration('httpClientIntegration');

    expect(integration).toBe(Sentry.httpClientIntegration);
    expect(global.document.querySelectorAll('script')).toHaveLength(0);
  });

  test('it injects a script tag if integration is not yet loaded', async () => {
    // @ts-expect-error For testing sake
    global.Sentry = {
      ...Sentry,
      httpClientIntegration: undefined,
    };

    const integrationPromise = lazyLoadIntegration('httpClientIntegration');
    const script = global.document.querySelector('script');

    expect(global.document.querySelectorAll('script')).toHaveLength(1);
    expect(script?.src).toEqual(`https://browser.sentry-cdn.com/${SDK_VERSION}/httpclient.min.js`);

    script!.dispatchEvent(new global.window.Event('error'));

    await expect(integrationPromise).rejects.toThrow('Error when loading integration: httpClientIntegration');
  });

  describe.each([undefined, 'https://cdn.example.com', 'https://cdn.example.com:8443/some/path/'])(
    'with Trusted Types and cdnBaseUrl %s',
    cdnBaseUrl => {
      beforeEach(() => {
        delete GLOBAL_OBJ.__SENTRY__;
        getCurrentScope().setClient({
          getOptions: () => ({ cdnBaseUrl }),
          getDsn: () => undefined,
        } as unknown as Client);
        vi.stubGlobal('trustedTypes', { createPolicy: (_name: string, rules: unknown) => rules });
      });

      afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        delete GLOBAL_OBJ.__SENTRY__;
      });

      test.each(LAZY_LOADABLE_NAMES)('the policy accepts the URL for %s', async name => {
        const appendChild = vi.spyOn(global.document.body, 'appendChild').mockImplementation(node => {
          node.dispatchEvent(new global.window.Event('error'));
          return node;
        });

        // A URL refused by the policy rejects with a different error, before the script is appended
        await expect(lazyLoadIntegration(name)).rejects.toThrow(`Error when loading integration: ${name}`);
        expect(appendChild).toHaveBeenCalledTimes(1);
      });
    },
  );
});
