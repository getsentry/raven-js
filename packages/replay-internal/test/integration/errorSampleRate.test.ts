/**
 * @vitest-environment jsdom
 */

import '../utils/mock-internal-setTimeout';
import { captureException, getClient, getCurrentScope } from '@sentry/core';
import type { MockInstance } from 'vitest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUFFER_CHECKOUT_TIME,
  DEFAULT_FLUSH_MIN_DELAY,
  MAX_REPLAY_DURATION,
  REPLAY_SESSION_KEY,
  SESSION_IDLE_EXPIRE_DURATION,
  WINDOW,
} from '../../src/constants';
import type { ReplayContainer } from '../../src/replay';
import { clearSession } from '../../src/session/clearSession';
import { addEvent } from '../../src/util/addEvent';
import { createOptionsEvent } from '../../src/util/handleRecordingEmit';
import { PerformanceEntryResource } from '../fixtures/performanceEntry/resource';
import type { RecordMock } from '../index';
import { BASE_TIMESTAMP } from '../index';
import { resetSdkMock } from '../mocks/resetSdkMock';
import type { DomHandler } from '../types';
import { getTestEventCheckout, getTestEventIncremental } from '../utils/getTestEvent';

async function advanceTimers(time: number) {
  vi.advanceTimersByTime(time);
  await new Promise(process.nextTick);
}

async function waitForFlush() {
  await advanceTimers(DEFAULT_FLUSH_MIN_DELAY);
}

describe('Integration | errorSampleRate', () => {
  beforeAll(() => {
    vi.useFakeTimers();
  });

  describe('basic', () => {
    let replay: ReplayContainer;
    let mockRecord: RecordMock;
    let domHandler: DomHandler;

    beforeEach(async () => {
      ({ mockRecord, domHandler, replay } = await resetSdkMock({
        replayOptions: {
          stickySession: true,
        },
        sentryOptions: {
          replaysSessionSampleRate: 0.0,
          replaysOnErrorSampleRate: 1.0,
        },
      }));
    });

    afterEach(async () => {
      clearSession(replay);
      replay.stop();
    });

    it('uploads a replay when `Sentry.captureException` is called and continues recording', async () => {
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);
      const optionsEvent = createOptionsEvent(replay);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();

      // Does not capture on mouse click
      domHandler({
        name: 'click',
        event: new Event('click'),
      });
      vi.runAllTimers();
      await new Promise(process.nextTick);
      expect(replay).not.toHaveLastSentReplay();

      captureException(new Error('testing'));

      // session gets immediately marked as dirty since error will
      // be linked to current session (replay) id. there's a possibility
      // that replay never gets flushed so we must mark as dirty so we
      // know to refresh session in the future.
      expect(replay.recordingMode).toBe('buffer');
      expect(replay.session?.dirty).toBe(true);

      await vi.advanceTimersToNextTimerAsync();
      // need 2nd tick to wait for `saveSession` to complete in `handleGlobalEvents
      await vi.advanceTimersToNextTimerAsync();

      // dirty gets reset after replay is flushed
      expect(replay.recordingMode).toBe('session');
      expect(replay.session?.dirty).toBe(false);

      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
        recordingData: JSON.stringify([
          { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 },
          optionsEvent,
          TEST_EVENT,
          {
            type: 5,
            timestamp: BASE_TIMESTAMP,
            data: {
              tag: 'breadcrumb',
              payload: {
                timestamp: BASE_TIMESTAMP / 1000,
                type: 'default',
                category: 'ui.click',
                message: '<unknown>',
                data: {},
              },
            },
          },
        ]),
      });

      await waitForFlush();

      // This is from when we stop recording and start a session recording
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 1 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
        recordingData: JSON.stringify([{ data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 }]),
      });

      vi.advanceTimersByTime(DEFAULT_FLUSH_MIN_DELAY);

      // Check that click will get captured
      domHandler({
        name: 'click',
        event: new Event('click'),
      });

      await waitForFlush();

      expect(replay).toHaveLastSentReplay({
        recordingData: JSON.stringify([
          {
            type: 5,
            timestamp: BASE_TIMESTAMP + 10000,
            data: {
              tag: 'breadcrumb',
              payload: {
                timestamp: (BASE_TIMESTAMP + 10000) / 1000,
                type: 'default',
                category: 'ui.click',
                message: '<unknown>',
                data: {},
              },
            },
          },
        ]),
      });
    });

    it('loads an old session with a previousSessionId set and can send buffered replay', async () => {
      const ADVANCED_TIME = 86400000;
      const optionsEvent = createOptionsEvent(replay);

      expect(replay.session?.started).toBe(BASE_TIMESTAMP);

      // advance time to make sure replay duration is invalid
      vi.advanceTimersByTime(ADVANCED_TIME);

      // full snapshot should update session start time
      mockRecord.takeFullSnapshot(true);
      expect(replay.session?.started).toBe(BASE_TIMESTAMP + ADVANCED_TIME);
      expect(replay.recordingMode).toBe('buffer');

      // advance so we can flush
      vi.advanceTimersByTime(DEFAULT_FLUSH_MIN_DELAY);

      captureException(new Error('testing'));
      await vi.advanceTimersToNextTimerAsync();
      // need 2nd tick to wait for `saveSession` to complete in `handleGlobalEvents
      await vi.advanceTimersToNextTimerAsync();

      // Converts to session mode
      expect(replay.recordingMode).toBe('session');
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
        recordingData: JSON.stringify([
          { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP + ADVANCED_TIME, type: 2 },
          { ...optionsEvent, timestamp: BASE_TIMESTAMP + ADVANCED_TIME },
        ]),
      });

      // capture next event
      domHandler({
        name: 'click',
        event: new Event('click'),
      });

      vi.advanceTimersByTime(DEFAULT_FLUSH_MIN_DELAY);
      await vi.advanceTimersToNextTimerAsync();

      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 1 },
        replayEventPayload: expect.objectContaining({
          // We don't change replay_type as it starts in buffer mode and that's
          // what we're interested in, even though recordingMode changes to
          // 'session'
          replay_type: 'buffer',
        }),
        recordingData: JSON.stringify([
          // There's a new checkout because we convert to session mode
          { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP + ADVANCED_TIME + DEFAULT_FLUSH_MIN_DELAY, type: 2 },
          {
            type: 5,
            timestamp: BASE_TIMESTAMP + ADVANCED_TIME + DEFAULT_FLUSH_MIN_DELAY,
            data: {
              tag: 'breadcrumb',
              payload: {
                timestamp: (BASE_TIMESTAMP + ADVANCED_TIME + DEFAULT_FLUSH_MIN_DELAY) / 1000,
                type: 'default',
                category: 'ui.click',
                message: '<unknown>',
                data: {},
              },
            },
          },
        ]),
      });
      await waitForFlush();
    });

    it('manually flushes replay and does not continue to record', async () => {
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);
      const optionsEvent = createOptionsEvent(replay);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();

      // Does not capture on mouse click
      domHandler({
        name: 'click',
        event: new Event('click'),
      });
      vi.runAllTimers();
      await new Promise(process.nextTick);
      expect(replay).not.toHaveLastSentReplay();

      replay.sendBufferedReplayOrFlush({ continueRecording: false });

      await vi.advanceTimersToNextTimerAsync();

      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
        recordingData: JSON.stringify([
          { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 },
          optionsEvent,
          TEST_EVENT,
          {
            type: 5,
            timestamp: BASE_TIMESTAMP,
            data: {
              tag: 'breadcrumb',
              payload: {
                timestamp: BASE_TIMESTAMP / 1000,
                type: 'default',
                category: 'ui.click',
                message: '<unknown>',
                data: {},
              },
            },
          },
        ]),
      });

      vi.advanceTimersByTime(DEFAULT_FLUSH_MIN_DELAY);
      // Check that click will not get captured
      domHandler({
        name: 'click',
        event: new Event('click'),
      });

      await waitForFlush();

      // This is still the last replay sent since we passed `continueRecording:
      // false`.
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
        recordingData: JSON.stringify([
          { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 },
          optionsEvent,
          TEST_EVENT,
          {
            type: 5,
            timestamp: BASE_TIMESTAMP,
            data: {
              tag: 'breadcrumb',
              payload: {
                timestamp: BASE_TIMESTAMP / 1000,
                type: 'default',
                category: 'ui.click',
                message: '<unknown>',
                data: {},
              },
            },
          },
        ]),
      });
    });

    it('handles multiple simultaneous flushes', async () => {
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);
      const optionsEvent = createOptionsEvent(replay);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();

      // Does not capture on mouse click
      domHandler({
        name: 'click',
        event: new Event('click'),
      });
      vi.runAllTimers();
      await new Promise(process.nextTick);
      expect(replay).not.toHaveLastSentReplay();

      replay.sendBufferedReplayOrFlush({ continueRecording: true });
      replay.sendBufferedReplayOrFlush({ continueRecording: true });

      await vi.advanceTimersToNextTimerAsync();

      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
        recordingData: JSON.stringify([
          { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 },
          optionsEvent,
          TEST_EVENT,
          {
            type: 5,
            timestamp: BASE_TIMESTAMP,
            data: {
              tag: 'breadcrumb',
              payload: {
                timestamp: BASE_TIMESTAMP / 1000,
                type: 'default',
                category: 'ui.click',
                message: '<unknown>',
                data: {},
              },
            },
          },
        ]),
      });
    });

    it('sets replay_id on DSC after converting from buffer to session mode', async () => {
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);

      // Simulate a cached DSC on the scope (as browserTracingIntegration would set)
      getCurrentScope().setPropagationContext({
        traceId: '00000000000000000000000000000000',
        sampleRand: 0,
        dsc: { trace_id: '00000000000000000000000000000000', sampled: 'true' },
      });

      expect(replay.recordingMode).toBe('buffer');
      const dsc = getCurrentScope().getPropagationContext().dsc!;
      expect(dsc.replay_id).toBeUndefined();

      await replay.sendBufferedReplayOrFlush({ continueRecording: true });
      await vi.advanceTimersToNextTimerAsync();

      expect(replay.recordingMode).toBe('session');
      expect(dsc.replay_id).toBe(replay.getSessionId());
    });

    // This tests a regression where we were calling flush indiscriminantly in `stop()`
    it('does not upload a replay event if error is not sampled', async () => {
      // We are trying to replicate the case where error rate is 0 and session
      // rate is > 0, we can't set them both to 0 otherwise
      // `_initializeSessionForSampling` is not called when initializing the plugin.
      replay.stop();
      replay['_options']['errorSampleRate'] = 0;
      replay['_initializeSessionForSampling']();
      replay.setInitialState();

      vi.runAllTimers();
      await new Promise(process.nextTick);
      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();
    });

    it('does not send a replay when triggering a full dom snapshot when document becomes visible after [SESSION_IDLE_EXPIRE_DURATION]ms', async () => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: function () {
          return 'visible';
        },
      });

      vi.advanceTimersByTime(SESSION_IDLE_EXPIRE_DURATION + 1);

      document.dispatchEvent(new Event('visibilitychange'));

      vi.runAllTimers();
      await new Promise(process.nextTick);

      expect(replay).not.toHaveLastSentReplay();
    });

    it('does not send a replay if user hides the tab and comes back within 60 seconds', async () => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: function () {
          return 'hidden';
        },
      });
      document.dispatchEvent(new Event('visibilitychange'));

      vi.runAllTimers();
      await new Promise(process.nextTick);

      expect(replay).not.toHaveLastSentReplay();

      // User comes back before `SESSION_IDLE_EXPIRE_DURATION` elapses
      vi.advanceTimersByTime(SESSION_IDLE_EXPIRE_DURATION - 100);
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: function () {
          return 'visible';
        },
      });
      document.dispatchEvent(new Event('visibilitychange'));

      vi.runAllTimers();
      await new Promise(process.nextTick);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();
    });

    it('does not upload a replay event when document becomes hidden', async () => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: function () {
          return 'hidden';
        },
      });

      // Pretend 5 seconds have passed
      const ELAPSED = 5000;
      vi.advanceTimersByTime(ELAPSED);

      const TEST_EVENT = getTestEventCheckout({ timestamp: BASE_TIMESTAMP });
      addEvent(replay, TEST_EVENT);

      document.dispatchEvent(new Event('visibilitychange'));

      vi.runAllTimers();
      await new Promise(process.nextTick);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();
    });

    it('does not upload a replay event if 5 seconds have elapsed since the last replay event occurred', async () => {
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);
      // Pretend 5 seconds have passed
      const ELAPSED = 5000;
      await advanceTimers(ELAPSED);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();

      vi.runAllTimers();
      await new Promise(process.nextTick);

      expect(replay).not.toHaveLastSentReplay();
    });

    it('does not upload a replay event if 15 seconds have elapsed since the last replay upload', async () => {
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      // Fire a new event every 4 seconds, 4 times
      [...Array(4)].forEach(() => {
        mockRecord._emitter(TEST_EVENT);
        vi.advanceTimersByTime(4000);
      });

      // We are at time = +16seconds now (relative to BASE_TIMESTAMP)
      // The next event should cause an upload immediately
      mockRecord._emitter(TEST_EVENT);
      await new Promise(process.nextTick);

      expect(replay).not.toHaveLastSentReplay();

      // There should also not be another attempt at an upload 5 seconds after the last replay event
      await waitForFlush();
      expect(replay).not.toHaveLastSentReplay();

      // Let's make sure it continues to work
      mockRecord._emitter(TEST_EVENT);
      await waitForFlush();
      vi.runAllTimers();
      await new Promise(process.nextTick);
      expect(replay).not.toHaveLastSentReplay();
    });

    // When the error session records as a normal session, we want to refresh
    // sampling after the session ends.
    it.each([
      ['MAX_REPLAY_DURATION', MAX_REPLAY_DURATION],
      ['SESSION_IDLE_DURATION', SESSION_IDLE_EXPIRE_DURATION],
    ])('refreshes replay if session had an error and exceeds %s', async (_label, waitTime) => {
      expect(replay.session?.segmentId).toBe(0);

      captureException(new Error('testing'));

      await vi.advanceTimersToNextTimerAsync();
      // need 2nd tick to wait for `saveSession` to complete in `handleGlobalEvents
      await vi.advanceTimersToNextTimerAsync();

      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
      });

      await waitForFlush();

      // segment_id is 1 because it sends twice on error
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 1 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
      });
      expect(replay.session?.segmentId).toBeGreaterThan(0);

      const sessionId = replay.getSessionId();

      // Idle for given time
      vi.advanceTimersByTime(waitTime + 1);
      await new Promise(process.nextTick);

      const TEST_EVENT = getTestEventIncremental({
        data: { name: 'lost event' },
        timestamp: BASE_TIMESTAMP,
      });
      mockRecord._emitter(TEST_EVENT);

      vi.runAllTimers();
      await new Promise(process.nextTick);

      // We stop recording after 15 minutes of inactivity in error mode

      // still no new replay sent
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 1 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
      });

      expect(replay.isEnabled()).toBe(true);
      expect(replay.getSessionId()).not.toBe(sessionId);
    });

    it.each([
      ['MAX_REPLAY_DURATION', MAX_REPLAY_DURATION],
      ['SESSION_IDLE_EXPIRE_DURATION', SESSION_IDLE_EXPIRE_DURATION],
    ])('continues buffering replay if session had no error and exceeds %s', async (_label, waitTime) => {
      const oldSessionId = replay.session?.id;
      expect(oldSessionId).toBeDefined();

      expect(replay).not.toHaveLastSentReplay();

      // Idle for given time
      vi.advanceTimersByTime(waitTime + 1);
      await new Promise(process.nextTick);

      const TEST_EVENT = getTestEventIncremental({
        data: { name: 'lost event' },
        timestamp: BASE_TIMESTAMP,
      });
      mockRecord._emitter(TEST_EVENT);

      vi.runAllTimers();
      await new Promise(process.nextTick);

      // in production, this happens at a time interval, here we mock this
      mockRecord.takeFullSnapshot(true);

      // still no new replay sent
      expect(replay).not.toHaveLastSentReplay();

      expect(replay.isEnabled()).toBe(true);
      expect(replay.isPaused()).toBe(false);
      expect(replay.recordingMode).toBe('buffer');

      domHandler({
        name: 'click',
        event: new Event('click'),
      });

      await waitForFlush();

      expect(replay).not.toHaveLastSentReplay();
      expect(replay.isEnabled()).toBe(true);
      expect(replay.isPaused()).toBe(false);
      expect(replay.recordingMode).toBe('buffer');

      // should still react to errors later on
      captureException(new Error('testing'));

      await vi.advanceTimersToNextTimerAsync();
      // need 2nd tick to wait for `saveSession` to complete in `handleGlobalEvents
      await vi.advanceTimersToNextTimerAsync();

      expect(replay.session?.id).toBe(oldSessionId);

      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
      });

      expect(replay.isEnabled()).toBe(true);
      expect(replay.isPaused()).toBe(false);
      expect(replay.recordingMode).toBe('session');
      expect(replay.session?.sampled).toBe('buffer');
      expect(replay.session?.segmentId).toBeGreaterThan(0);
    });

    // Should behave the same as above test
    it('stops replay if user has been idle for more than SESSION_IDLE_EXPIRE_DURATION and does not start a new session thereafter', async () => {
      const oldSessionId = replay.session?.id;
      expect(oldSessionId).toBeDefined();

      // Idle for 15 minutes
      vi.advanceTimersByTime(SESSION_IDLE_EXPIRE_DURATION + 1);

      const TEST_EVENT = getTestEventIncremental({
        data: { name: 'lost event' },
        timestamp: BASE_TIMESTAMP,
      });
      mockRecord._emitter(TEST_EVENT);
      expect(replay).not.toHaveLastSentReplay();

      vi.runAllTimers();
      await new Promise(process.nextTick);

      // We stop recording after SESSION_IDLE_EXPIRE_DURATION of inactivity in error mode
      expect(replay).not.toHaveLastSentReplay();
      expect(replay.isEnabled()).toBe(true);
      expect(replay.isPaused()).toBe(false);
      expect(replay.recordingMode).toBe('buffer');

      // should still react to errors later on
      captureException(new Error('testing'));

      await new Promise(process.nextTick);
      vi.advanceTimersByTime(DEFAULT_FLUSH_MIN_DELAY);
      await new Promise(process.nextTick);
      expect(replay.session?.id).toBe(oldSessionId);

      // buffered events
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
      });

      // `startRecording` full checkout
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          replay_type: 'buffer',
        }),
      });

      expect(replay.isEnabled()).toBe(true);
      expect(replay.isPaused()).toBe(false);
      expect(replay.recordingMode).toBe('session');
      expect(replay.session?.sampled).toBe('buffer');
      expect(replay.session?.segmentId).toBeGreaterThan(0);
    });

    it('has the correct timestamps with deferred root event and last replay update', async () => {
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);
      const optionsEvent = createOptionsEvent(replay);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();

      await vi.advanceTimersByTimeAsync(DEFAULT_FLUSH_MIN_DELAY);

      captureException(new Error('testing'));

      vi.advanceTimersByTime(DEFAULT_FLUSH_MIN_DELAY);
      await vi.advanceTimersToNextTimerAsync();

      expect(replay).toHaveLastSentReplay({
        recordingData: JSON.stringify([
          { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 },
          optionsEvent,
          TEST_EVENT,
        ]),
        replayEventPayload: expect.objectContaining({
          replay_start_timestamp: BASE_TIMESTAMP / 1000,
          timestamp: (BASE_TIMESTAMP + DEFAULT_FLUSH_MIN_DELAY + DEFAULT_FLUSH_MIN_DELAY) / 1000,
          error_ids: [expect.any(String)],
          trace_ids: [],
          urls: ['http://localhost:3000/'],
          replay_id: expect.any(String),
        }),
        recordingPayloadHeader: { segment_id: 0 },
      });
    });

    it('has correct timestamps when error occurs much later than initial pageload/checkout', async () => {
      const ELAPSED = BUFFER_CHECKOUT_TIME;
      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);

      // add a mock performance event
      replay.performanceEntries.push(PerformanceEntryResource());

      vi.runAllTimers();
      await new Promise(process.nextTick);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();

      vi.advanceTimersByTime(ELAPSED);

      // in production, this happens at a time interval
      // session started time should be updated to this current timestamp
      mockRecord.takeFullSnapshot(true);
      const optionsEvent = createOptionsEvent(replay);

      vi.runAllTimers();
      await new Promise(process.nextTick);

      expect(replay).not.toHaveLastSentReplay();

      captureException(new Error('testing'));

      await vi.advanceTimersToNextTimerAsync();
      // need 2nd tick to wait for `saveSession` to complete in `handleGlobalEvents
      await vi.advanceTimersToNextTimerAsync();

      // This is still the timestamp from the full snapshot we took earlier
      expect(replay.session?.started).toBe(BASE_TIMESTAMP + ELAPSED);

      // Does not capture mouse click
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
        replayEventPayload: expect.objectContaining({
          // Make sure the old performance event is thrown out
          replay_start_timestamp: (BASE_TIMESTAMP + ELAPSED) / 1000,
        }),
        recordingData: JSON.stringify([
          {
            data: { isCheckout: true },
            timestamp: BASE_TIMESTAMP + ELAPSED,
            type: 2,
          },
          optionsEvent,
        ]),
      });
    });

    it('refreshes replay when user goes idle', async () => {
      vi.setSystemTime(BASE_TIMESTAMP);

      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();

      captureException(new Error('testing'));

      await vi.advanceTimersToNextTimerAsync();
      await vi.advanceTimersToNextTimerAsync();

      expect(replay).toHaveLastSentReplay();

      // Flush from calling `stopRecording`
      await waitForFlush();

      // Now wait after session expires - should stop recording
      mockRecord.takeFullSnapshot.mockClear();
      (getClient()!.getTransport()!.send as unknown as MockInstance<any>).mockClear();

      expect(replay).not.toHaveLastSentReplay();

      const sessionId = replay.getSessionId();

      // Go idle
      vi.advanceTimersByTime(SESSION_IDLE_EXPIRE_DURATION + 1);
      await new Promise(process.nextTick);

      mockRecord._emitter(TEST_EVENT);

      expect(replay).not.toHaveLastSentReplay();

      await waitForFlush();

      expect(replay).not.toHaveLastSentReplay();
      expect(mockRecord.takeFullSnapshot).toHaveBeenCalledTimes(0);
      expect(replay.isEnabled()).toBe(true);
      expect(replay.getSessionId()).not.toBe(sessionId);
    });

    it('refreshes replay when session exceeds max length after latest captured error', async () => {
      const sessionId = replay.session?.id;
      vi.setSystemTime(BASE_TIMESTAMP);

      const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
      mockRecord._emitter(TEST_EVENT);

      expect(mockRecord.takeFullSnapshot).not.toHaveBeenCalled();
      expect(replay).not.toHaveLastSentReplay();

      await vi.runAllTimersAsync();

      await vi.advanceTimersByTimeAsync(2 * MAX_REPLAY_DURATION);

      // in production, this happens at a time interval, here we mock this
      mockRecord.takeFullSnapshot(true);

      captureException(new Error('testing'));

      // Flush due to exception
      await vi.advanceTimersToNextTimerAsync();
      await waitForFlush();

      expect(replay.session?.id).toBe(sessionId);
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 0 },
      });

      // This comes from `startRecording()` in `sendBufferedReplayOrFlush()`
      await waitForFlush();
      expect(replay).toHaveLastSentReplay({
        recordingPayloadHeader: { segment_id: 1 },
        recordingData: JSON.stringify([
          {
            data: {
              isCheckout: true,
            },
            timestamp: BASE_TIMESTAMP + 2 * MAX_REPLAY_DURATION + DEFAULT_FLUSH_MIN_DELAY,
            type: 2,
          },
        ]),
      });

      // Now wait after session expires - should stop recording
      mockRecord.takeFullSnapshot.mockClear();
      (getClient()!.getTransport()!.send as unknown as MockInstance<any>).mockClear();

      await advanceTimers(MAX_REPLAY_DURATION);

      mockRecord._emitter(TEST_EVENT);
      await vi.runAllTimersAsync();

      expect(replay).not.toHaveLastSentReplay();
      expect(mockRecord.takeFullSnapshot).toHaveBeenCalledTimes(0);
      expect(replay.isEnabled()).toBe(true);
      expect(replay.getSessionId()).not.toBe(sessionId);

      // Once the session is stopped after capturing a replay already
      // (buffer-mode), another error will trigger a new replay
      captureException(new Error('testing'));

      await new Promise(process.nextTick);
      vi.advanceTimersByTime(DEFAULT_FLUSH_MIN_DELAY);
      await new Promise(process.nextTick);
      expect(replay).toHaveLastSentReplay();
    });

    it('handles very long active buffer session', async () => {
      const stepDuration = 10_000;
      const steps = 5_000;

      vi.setSystemTime(BASE_TIMESTAMP);

      expect(replay).not.toHaveLastSentReplay();

      let optionsEvent = createOptionsEvent(replay);

      for (let i = 1; i <= steps; i++) {
        vi.advanceTimersByTime(stepDuration);
        optionsEvent = createOptionsEvent(replay);
        mockRecord._emitter({ data: { step: i }, timestamp: BASE_TIMESTAMP + stepDuration * i, type: 2 }, true);
        mockRecord._emitter({ data: { step: i }, timestamp: BASE_TIMESTAMP + stepDuration * i + 5, type: 3 });
      }

      expect(replay).not.toHaveLastSentReplay();

      expect(replay.isEnabled()).toBe(true);
      expect(replay.isPaused()).toBe(false);
      expect(replay.recordingMode).toBe('buffer');

      // Now capture an error
      captureException(new Error('testing'));
      await vi.advanceTimersToNextTimerAsync();
      await vi.advanceTimersToNextTimerAsync();

      expect(replay).toHaveLastSentReplay({
        recordingData: JSON.stringify([
          { data: { step: steps }, timestamp: BASE_TIMESTAMP + stepDuration * steps, type: 2 },
          optionsEvent,
          { data: { step: steps }, timestamp: BASE_TIMESTAMP + stepDuration * steps + 5, type: 3 },
        ]),
        replayEventPayload: expect.objectContaining({
          replay_start_timestamp: (BASE_TIMESTAMP + stepDuration * steps) / 1000,
          error_ids: [expect.any(String)],
          trace_ids: [],
          urls: ['http://localhost:3000/'],
          replay_id: expect.any(String),
        }),
        recordingPayloadHeader: { segment_id: 0 },
      });
    });
  });

  /**
   * If an error happens, we switch the recordingMode to `session`,
   * but keep `sampled=buffer`.
   * This test should verify that if we load such a session from sessionStorage, the session is eventually correctly ended.
   */
  it('handles buffer sessions that previously had an error', async () => {
    // Pretend that a session is already saved before loading replay
    WINDOW.sessionStorage.setItem(
      REPLAY_SESSION_KEY,
      `{"segmentId":1,"id":"fd09adfc4117477abc8de643e5a5798a","sampled":"buffer","started":${BASE_TIMESTAMP},"lastActivity":${BASE_TIMESTAMP}}`,
    );
    const { mockRecord, replay, integration } = await resetSdkMock({
      replayOptions: {
        stickySession: true,
      },
      sentryOptions: {
        replaysOnErrorSampleRate: 1.0,
      },
      autoStart: false,
    });
    integration['_initialize'](getClient()!);

    expect(replay.recordingMode).toBe('session');
    const sessionId = replay.getSessionId();

    // Waiting for max life should eventually refresh the session
    // We simulate a full checkout which would otherwise be done automatically
    for (let i = 0; i < MAX_REPLAY_DURATION / 60_000; i++) {
      vi.advanceTimersByTime(60_000);
      await new Promise(process.nextTick);
      mockRecord.takeFullSnapshot(true);
    }

    expect(replay.isEnabled()).toBe(true);
    // New sessionId indicates that we refreshed the session
    expect(replay.getSessionId()).not.toEqual(sessionId);
  });

  it('handles buffer sessions that never had an error', async () => {
    // Pretend that a session is already saved before loading replay
    WINDOW.sessionStorage.setItem(
      REPLAY_SESSION_KEY,
      `{"segmentId":0,"id":"fd09adfc4117477abc8de643e5a5798a","sampled":"buffer","started":${BASE_TIMESTAMP},"lastActivity":${BASE_TIMESTAMP}}`,
    );
    const { mockRecord, replay, integration } = await resetSdkMock({
      replayOptions: {
        stickySession: true,
      },
      sentryOptions: {
        replaysOnErrorSampleRate: 1.0,
      },
      autoStart: false,
    });
    integration['_initialize'](getClient()!);

    vi.runAllTimers();

    await new Promise(process.nextTick);
    const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
    mockRecord._emitter(TEST_EVENT);

    expect(replay).not.toHaveLastSentReplay();

    // Waiting for max life should eventually stop recording
    // We simulate a full checkout which would otherwise be done automatically
    for (let i = 0; i < MAX_REPLAY_DURATION / 60_000; i++) {
      vi.advanceTimersByTime(60_000);
      await new Promise(process.nextTick);
      mockRecord.takeFullSnapshot(true);
    }

    expect(replay).not.toHaveLastSentReplay();
    expect(replay.isEnabled()).toBe(true);
  });

  /**
   * This is testing a case that should only happen with error-only sessions.
   * Previously we had assumed that loading a session from session storage meant
   * that the session was not new. However, this is not the case with error-only
   * sampling since we can load a saved session that did not have an error (and
   * thus no replay was created).
   */
  it('sends a replay after loading the session from storage', async () => {
    // Pretend that a session is already saved before loading replay
    WINDOW.sessionStorage.setItem(
      REPLAY_SESSION_KEY,
      `{"segmentId":0,"id":"fd09adfc4117477abc8de643e5a5798a","sampled":"buffer","started":${BASE_TIMESTAMP},"lastActivity":${BASE_TIMESTAMP}}`,
    );
    const { mockRecord, replay, integration } = await resetSdkMock({
      replayOptions: {
        stickySession: true,
      },
      sentryOptions: {
        replaysOnErrorSampleRate: 1.0,
      },
      autoStart: false,
    });
    integration['_initialize'](getClient()!);
    const optionsEvent = createOptionsEvent(replay);

    const TEST_EVENT = getTestEventIncremental({ timestamp: BASE_TIMESTAMP });
    mockRecord._emitter(TEST_EVENT);

    expect(replay).not.toHaveLastSentReplay();

    captureException(new Error('testing'));

    // 2 ticks to send replay from an error
    await vi.advanceTimersToNextTimerAsync();
    await vi.advanceTimersToNextTimerAsync();

    // Buffered events before error
    expect(replay).toHaveLastSentReplay({
      recordingPayloadHeader: { segment_id: 0 },
      recordingData: JSON.stringify([
        { data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 },
        optionsEvent,
        TEST_EVENT,
      ]),
    });

    // `startRecording()` after switching to session mode to continue recording
    await vi.advanceTimersToNextTimerAsync();

    // Latest checkout when we call `startRecording` again after uploading segment
    // after an error occurs (e.g. when we switch to session replay recording)
    expect(replay).toHaveLastSentReplay({
      recordingPayloadHeader: { segment_id: 1 },
      recordingData: JSON.stringify([{ data: { isCheckout: true }, timestamp: BASE_TIMESTAMP, type: 2 }]),
    });
  });
});
