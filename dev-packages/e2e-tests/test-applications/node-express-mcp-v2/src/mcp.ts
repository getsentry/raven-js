import { randomUUID } from 'node:crypto';
import express from 'express';
import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { createFeedbackTool } from '@sentry/mcp';
import { z } from 'zod';

const mcpRouter = express.Router();

// Intentionally NOT wrapped with `wrapMcpServerWithSentry`: the `mcpServer` integration
// auto-instruments the `McpServer` constructor, so spans must be produced anyway.
const server = new McpServer({
  name: 'Echo-V2',
  version: '2.0.0',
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
  { description: 'Echo tool', inputSchema: z.object({ message: z.string() }) },
  async ({ message }) => ({
    content: [{ type: 'text', text: `Tool echo: ${message}` }],
  }),
);

server.registerPrompt(
  'echo',
  { description: 'Echo prompt', argsSchema: z.object({ message: z.string() }) },
  ({ message }) => ({
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `Please process this message: ${message}`,
        },
      },
    ],
  }),
);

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

// SDK v2 writes `structuredContent` that is not an object as a text block when the result has none, so the hint must
// come after it.
server.registerTool('structured-error', {}, async () => ({
  isError: true,
  content: [],
  structuredContent: ['quota exceeded', 'retry in 60s'],
}));

server.registerTool('bad-output', { outputSchema: z.object({ count: z.number() }) }, async () => ({
  content: [{ type: 'text', text: 'not a count' }],
  structuredContent: { count: 'not a count' } as unknown as { count: number },
}));

// Registered by hand, unlike the v1 app, to get the handle that turns the tool off.
const feedbackTool = createFeedbackTool({ serverName: 'Echo-V2', server });
const registeredFeedbackTool = server.registerTool(feedbackTool.name, feedbackTool.config, feedbackTool.handler);

server.registerTool('disable-feedback', {}, async () => {
  registeredFeedbackTool.disable();

  return { content: [{ type: 'text', text: 'Feedback tool disabled.' }] };
});

const transports: Record<string, NodeStreamableHTTPServerTransport> = {};

mcpRouter.post('/mcp', async (req, res) => {
  const sessionId = req.headers['mcp-session-id'] as string | undefined;

  try {
    let transport: NodeStreamableHTTPServerTransport;

    if (sessionId && transports[sessionId]) {
      transport = transports[sessionId];
    } else if (!sessionId && req.body?.method === 'initialize') {
      transport = new NodeStreamableHTTPServerTransport({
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
