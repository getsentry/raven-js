import { defineEventHandler } from '#imports';

export default defineEventHandler(() => {
  throw new Error('Cron job failed');
});
