import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker';
import * as Sentry from '@sentry/cloudflare';
import { createFeedbackTool, feedbackHint } from '@sentry/mcp';
import * as z from 'zod';

interface Env {
  SENTRY_DSN: string;
}

function registerTools(server: McpServer, serverName: string): void {
  const feedbackTool = createFeedbackTool({ serverName });
  server.registerTool(feedbackTool.name, feedbackTool.config, feedbackTool.handler);
  server.registerTool('hint', { inputSchema: { delay: z.number() } }, async ({ delay }) => {
    await new Promise(resolve => setTimeout(resolve, delay));

    return { content: [{ type: 'text' as const, text: feedbackHint() }] };
  });
}

async function connect(server: McpServer): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  // The default validator compiles schemas with `new Function`, which workerd does not allow.
  const client = new Client(
    { name: 'test-client', version: '1.0.0' },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );
  await client.connect(clientTransport);

  return client;
}

async function hint(client: Client, delay: number): Promise<unknown> {
  const result = await client.callTool({ name: 'hint', arguments: { delay } });

  return result.content;
}

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
  }),
  {
    async fetch(_request, _env, _ctx) {
      // Tools registered before the server is wrapped
      const orders = new McpServer({ name: 'orders', version: '1.0.0' });
      registerTools(orders, 'Orders');
      Sentry.wrapMcpServerWithSentry(orders);

      // Tools registered after, so they get the wrapper's error capture
      const billing = Sentry.wrapMcpServerWithSentry(new McpServer({ name: 'billing', version: '1.0.0' }));
      registerTools(billing, 'Billing');

      // Never connected, but its feedback tool is the last one created
      registerTools(new McpServer({ name: 'payments', version: '1.0.0' }), 'Payments');

      const [ordersClient, billingClient] = await Promise.all([connect(orders), connect(billing)]);
      // Interleaved, so each hint is made while the other server's call is in flight
      const [ordersHint, billingHint] = await Promise.all([hint(ordersClient, 20), hint(billingClient, 10)]);

      return Response.json({ orders: ordersHint, billing: billingHint, outsideRequest: feedbackHint() });
    },
  },
);
