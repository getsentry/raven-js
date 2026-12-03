import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { McpAgent } from 'agents/mcp';
import * as z from 'zod';

// No Sentry calls and no `wrapMcpServerWithSentry`: the Sentry vite plugin instruments all of it at build time.
export class MyMCPAgent extends McpAgent<Env> {
  server = new McpServer({ name: 'cloudflare-mcp-vite', version: '1.0.0' });

  async init(): Promise<void> {
    this.server.registerTool('echo', { inputSchema: { message: z.string() } }, async ({ message }) => ({
      content: [{ type: 'text' as const, text: `Echo: ${message}` }],
    }));

    this.server.registerTool('returns-error', {}, async () => ({
      isError: true,
      content: [{ type: 'text' as const, text: 'Upstream returned 500.' }],
    }));
  }
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return MyMCPAgent.serve('/mcp', { binding: 'MCP_AGENT' }).fetch(request, env, ctx);
  },
};
