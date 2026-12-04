import { defineHandler } from 'nitro/h3';

export default defineHandler(() => {
  (globalThis as { __scheduledErrorsLeft?: number }).__scheduledErrorsLeft = 2;
  return { status: 'ok' };
});
