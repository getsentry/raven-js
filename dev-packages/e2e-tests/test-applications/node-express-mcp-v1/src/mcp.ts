import { randomUUID } from 'node:crypto';
import express from 'express';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { addFeedbackTool } from '@sentry/mcp';
import { z } from 'zod';

const mcpRouter = express.Router();

// Intentionally NOT wrapped with `wrapMcpServerWithSentry`: the `mcpServer` integration
// auto-instruments the `McpServer` constructor, so spans must be produced anyway.
const server = new McpServer({
  name: 'Echo-V1',
  version: '1.0.0',
});

server.registerResource(
  'echo',
  new ResourceTemplate('echo://{message}', { list: undefined }),
  { title: 'Echo Resource' },
  async (uri, { message }) => ({
    contents: [
      {
        uri: uri.href,
        text: `Resource echo: ${message}`,
      },
    ],
  }),
);

server.registerTool(
  'echo',
  { description: 'Echo tool', inputSchema: { message: z.string() } },
  async ({ message }) => ({
    content: [{ type: 'text', text: `Tool echo: ${message}` }],
  }),
);

server.registerPrompt('echo', { description: 'Echo prompt', argsSchema: { message: z.string() } }, ({ message }) => ({
  messages: [
    {
      role: 'user',
      content: {
        type: 'text',
        text: `Please process this message: ${message}`,
      },
    },
  ],
}));

server.registerTool('always-error', {}, async () => {
  throw new Error('intentional error for span status testing');
});

// One tool per kind of failure the feedback hint covers. Each goes through a different part of the SDK, so these catch
// SDK changes that break the hint.
server.registerTool('aborted-fetch', {}, async () => {
  await fetch('http://localhost:1', { signal: AbortSignal.abort() });

  return { content: [] };
});

server.registerTool('returns-error', {}, async () => ({
  isError: true,
  content: [{ type: 'text', text: 'Upstream returned 500.' }],
}));

server.registerTool('bad-output', { outputSchema: { count: z.number() } }, async () => ({
  content: [{ type: 'text', text: 'not a count' }],
  structuredContent: { count: 'not a count' } as unknown as { count: number },
}));

addFeedbackTool(server, { serverName: 'Echo-V1' });

const transports: Record<string, StreamableHTTPServerTransport> = {};

mcpRouter.post('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;

  try {
    let transport: StreamableHTTPServerTransport;

    if (sessionId && transports[sessionId]) {
      transport = transports[sessionId];
    } else if (!sessionId && req.body?.method === 'initialize') {
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: sid => {
          transports[sid] = transport;
        },
      });

      transport.onclose = () => {
        const sid = transport.sessionId;
        if (sid && transports[sid]) {
          delete transports[sid];
        }
      };

      await server.connect(transport);
    } else {
      res.status(400).json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Bad Request: No valid session ID provided' },
        id: null,
      });
      return;
    }

    await transport.handleRequest(req, res, req.body);
  } catch (error) {
    console.error('Error handling MCP request:', error);
    if (!res.headersSent) {
      res.status(500).json({
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      });
    }
  }
});

mcpRouter.get('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;
  if (!sessionId || !transports[sessionId]) {
    res.status(400).send('Invalid or missing session ID');
    return;
  }
  await transports[sessionId].handleRequest(req, res);
});

mcpRouter.delete('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;
  if (!sessionId || !transports[sessionId]) {
    res.status(400).send('Invalid or missing session ID');
    return;
  }
  await transports[sessionId].handleRequest(req, res);
});

export { mcpRouter };
