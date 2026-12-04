import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker';
import * as Sentry from '@sentry/cloudflare';
import { addFeedbackTool, createFeedbackTool, feedbackHint } from '@sentry/mcp';
import * as z from 'zod';

interface Env {
  SENTRY_DSN: string;
}

function registerTools(server: McpServer, serverName: string): void {
  const feedbackTool = createFeedbackTool({ serverName });
  server.registerTool(feedbackTool.name, feedbackTool.config, feedbackTool.handler);
  registerHintTool(server);
}

function registerHintTool(server: McpServer): void {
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

      // The path `mcpFeedbackIntegration` takes
      const shipping = Sentry.wrapMcpServerWithSentry(new McpServer({ name: 'shipping', version: '1.0.0' }));
      addFeedbackTool(shipping, { serverName: 'Shipping' });
      registerHintTool(shipping);

      // Never connected, but its feedback tool is the last one created
      registerTools(new McpServer({ name: 'payments', version: '1.0.0' }), 'Payments');

      const clients = await Promise.all([connect(orders), connect(billing), connect(shipping)]);
      // Interleaved, so each hint is made while the other servers' calls are in flight
      const [ordersHint, billingHint, shippingHint] = await Promise.all([
        hint(clients[0], 30),
        hint(clients[1], 20),
        hint(clients[2], 10),
      ]);

      return Response.json({
        orders: ordersHint,
        billing: billingHint,
        shipping: shippingHint,
        outsideRequest: feedbackHint(),
      });
    },
  },
);
