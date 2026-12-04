export const GET = () => {
  return new Response(JSON.stringify({ message: 'Cron job executed successfully' }));
};
