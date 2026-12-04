import * as Sentry from '@sentry/cloudflare';
import { McpAgent } from 'agents/mcp';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import * as z from 'zod';
import { mcpFeedbackIntegration } from '@sentry/mcp';

class MyMCPAgentBase extends McpAgent<Env, unknown, Record<string, unknown>> {
  #mcpServer = Sentry.wrapMcpServerWithSentry(
    new McpServer({
      name: 'cloudflare-mcp-agent',
      version: '1.0.0',
    }),
  );

  get server() {
    return this.#mcpServer;
  }

  async init(): Promise<void> {
    this.#mcpServer.registerTool(
      'my-tool',
      {
        title: 'My Tool',
        description: 'My Tool Description',
        inputSchema: {
          message: z.string(),
        },
      },
      async ({ message }) => {
        const span = Sentry.getActiveSpan();

        await new Promise(resolve => setTimeout(resolve, 500));

        if (span) {
          span.setAttribute('mcp.tool.name', 'my-tool');
          span.setAttribute('mcp.tool.extra', 'from-mcpagent');
        }

        return {
          content: [
            {
              type: 'text' as const,
              text: `Tool my-tool: ${message}`,
            },
          ],
        };
      },
    );

    // One tool per kind of failure the feedback hint covers. Each goes through a different part of the SDK, so these
    // catch SDK and `agents` changes that break the hint.
    this.#mcpServer.registerTool('aborted-fetch', {}, async () => {
      await fetch('http://localhost:1', { signal: AbortSignal.abort() });

      return { content: [] };
    });

    this.#mcpServer.registerTool('returns-error', {}, async () => ({
      isError: true,
      content: [{ type: 'text' as const, text: 'Upstream returned 500.' }],
    }));

    this.#mcpServer.registerTool('bad-output', { outputSchema: { count: z.number() } }, async () => ({
      content: [{ type: 'text' as const, text: 'not a count' }],
      structuredContent: { count: 'not a count' } as unknown as { count: number },
    }));
  }
}

export const MyMCPAgent = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => ({
    dsn: env.E2E_TEST_DSN,
    environment: 'qa',
    tunnel: `http://localhost:3031/`,
    tracesSampleRate: 1.0,
    debug: true,
    dataCollection: {
      mcp: {
        inputs: false,
        outputs: false,
      },
    },
    integrations: [mcpFeedbackIntegration()],
    transportOptions: {
      bufferSize: 1000,
    },
  }),
  MyMCPAgentBase,
);

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.E2E_TEST_DSN,
    environment: 'qa',
    tunnel: `http://localhost:3031/`,
    tracesSampleRate: 1.0,
    debug: true,
    // The worker and the Durable Object share one cached client per isolate, so the entrypoint that
    // initializes first decides the data collection settings for both.
    dataCollection: {
      mcp: {
        inputs: false,
        outputs: false,
      },
    },
    integrations: [mcpFeedbackIntegration()],
    transportOptions: {
      bufferSize: 1000,
    },
  }),
  MyMCPAgent.serve('/mcp', { binding: 'MCP_AGENT' }),
);
