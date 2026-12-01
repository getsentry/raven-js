import { defineEventHandler } from '#imports';

export default defineEventHandler(() => {
  return { message: 'Cron job executed successfully' };
});
