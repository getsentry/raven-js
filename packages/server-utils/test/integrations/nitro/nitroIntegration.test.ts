import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureStorageEvents } from '../../../src/integrations/nitro/captureStorageEvents';
import { captureTracingEvents } from '../../../src/integrations/nitro/captureTracingEvents';
import { captureServerTimingHeaders } from '../../../src/integrations/nitro/setServerTimingHeaders';
import { nitroIntegration } from '../../../src/integrations/nitro';
import type { NitroIntegration } from '../../../src/integrations/nitro/captureErrors';

vi.mock('../../../src/integrations/nitro/captureStorageEvents', () => ({ captureStorageEvents: vi.fn() }));
vi.mock('../../../src/integrations/nitro/captureTracingEvents', () => ({ captureTracingEvents: vi.fn() }));
vi.mock('../../../src/integrations/nitro/setServerTimingHeaders', () => ({ captureServerTimingHeaders: vi.fn() }));

describe('nitroIntegration', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('enables all instrumentation by default', () => {
    nitroIntegration().setupOnce!();

    expect(captureTracingEvents).toHaveBeenCalledTimes(1);
    expect(captureTracingEvents).toHaveBeenCalledWith({ middleware: true });
    expect(captureStorageEvents).toHaveBeenCalledTimes(1);
    expect(captureServerTimingHeaders).toHaveBeenCalledTimes(1);
  });

  it('turns off h3 middleware spans when `middleware` is disabled', () => {
    nitroIntegration({ middleware: false }).setupOnce!();

    expect(captureTracingEvents).toHaveBeenCalledTimes(1);
    expect(captureTracingEvents).toHaveBeenCalledWith({ middleware: false });
    expect(captureStorageEvents).toHaveBeenCalledTimes(1);
    expect(captureServerTimingHeaders).toHaveBeenCalledTimes(1);
  });

  it('skips Server-Timing headers when `serverTiming` is disabled', () => {
    nitroIntegration({ serverTiming: false }).setupOnce!();

    expect(captureTracingEvents).toHaveBeenCalledTimes(1);
    expect(captureStorageEvents).toHaveBeenCalledTimes(1);
    expect(captureServerTimingHeaders).not.toHaveBeenCalled();
  });

  it('skips storage spans when `storage` is disabled', () => {
    nitroIntegration({ storage: false }).setupOnce!();

    expect(captureTracingEvents).toHaveBeenCalledTimes(1);
    expect(captureStorageEvents).not.toHaveBeenCalled();
    expect(captureServerTimingHeaders).toHaveBeenCalledTimes(1);
  });

  it('exposes `shouldHandleError` to the error capture', () => {
    const shouldHandleError = (): boolean => false;

    const withCallback = nitroIntegration({ shouldHandleError }) as NitroIntegration;
    const withoutCallback = nitroIntegration() as NitroIntegration;

    expect(withCallback.getShouldHandleError?.()).toBe(shouldHandleError);
    expect(withoutCallback.getShouldHandleError?.()).toBeUndefined();
  });
});
