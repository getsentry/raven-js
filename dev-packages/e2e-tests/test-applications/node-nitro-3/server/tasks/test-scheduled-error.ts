import { defineTask } from 'nitro/task';

const state = globalThis as { __scheduledErrorsLeft?: number; __scheduledErrorRun?: number };

export default defineTask({
  meta: { name: 'test-scheduled-error' },
  run: () => {
    // Only throws after `/api/arm-scheduled-error`, so a run every second does not report errors during other tests.
    if (!state.__scheduledErrorsLeft) {
      return { result: 'ok' };
    }
    state.__scheduledErrorsLeft--;
    state.__scheduledErrorRun = (state.__scheduledErrorRun ?? 0) + 1;
    throw new Error(`This is a scheduled task error ${state.__scheduledErrorRun}`);
  },
});
