import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker';
import * as z from 'zod';

export default {
  async fetch(_request, _env, _ctx) {
    // Not wrapped with `wrapMcpServerWithSentry`: the vite plugin instruments `McpServer`.
    const server = new McpServer({ name: 'mcp-server-worker', version: '1.0.0' });
    server.registerTool('echo', { inputSchema: { message: z.string() } }, async ({ message }) => ({
      content: [{ type: 'text' as const, text: `Echo: ${message}` }],
    }));
    server.registerTool('returns-error', {}, async () => ({
      isError: true,
      content: [{ type: 'text' as const, text: 'Upstream returned 500.' }],
    }));

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    // The default validator compiles schemas with `new Function`, which workerd does not allow.
    const client = new Client(
      { name: 'test-client', version: '1.0.0' },
      { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    );
    await client.connect(clientTransport);

    const tools = await client.listTools();
    const echo = await client.callTool({ name: 'echo', arguments: { message: 'hi' } });
    const failed = await client.callTool({ name: 'returns-error', arguments: {} });
    const feedback = await client.callTool({
      name: 'submit_feedback',
      arguments: { task: 'report from an agent', kind: 'idea', impact: 'friction', description: 'From a worker.' },
    });
    await client.close();

    return Response.json({
      tools: tools.tools.map(tool => tool.name),
      echo: echo.content,
      failed: failed.content,
      feedback: feedback.content,
    });
  },
} satisfies ExportedHandler;
