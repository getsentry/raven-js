import { MCP_CLIENT_NAME } from '@sentry/conventions/attributes';
import { getActiveSpan, isObjectLike, spanToJSON } from '@sentry/core';
import type { ErrorHintFilter } from './errorHints';
import { addErrorHints } from './errorHints';
import type { AgentFeedback } from './captureFeedback';
import {
  captureAgentFeedback,
  DEFAULT_FEEDBACK_TOOL_NAME,
  feedbackInputSchema,
  feedbackOutputSchema,
  getFeedbackToolDescription,
  setRegisteredFeedbackTool,
} from './captureFeedback';

/**
 * Options of the feedback tool, shared by `createFeedbackTool` and `mcpFeedbackIntegration`.
 */
export interface FeedbackToolOptions {
  /**
   * Full name of the server, such as `Acme MCP`. The tool description then says "the {serverName} server" and the
   * hints say "report it to the {serverName} team". Defaults to "this MCP server".
   */
  serverName?: string | undefined;
  /**
   * Name of the tool. Defaults to `submit_feedback`.
   */
  name?: string | undefined;
  /**
   * Replaces the default tool description.
   */
  description?: string | undefined;
  /**
   * Extra scrubbing applied to each report's message. See `captureAgentFeedback`.
   */
  scrub?: ((message: string) => string) | undefined;
}

/**
 * Options for `createFeedbackTool`.
 */
export interface CreateFeedbackToolOptions extends FeedbackToolOptions {
  /**
   * The MCP server the tool is registered on. Each report then names the agent that sent it, and the server's
   * other tools get error hints.
   *
   * @deprecated Use `mcpFeedbackIntegration`, which registers the tool and adds the error hints for you.
   */
  server?: object | undefined;
  /**
   * Whether failed calls to the server's other tools point the agent at the feedback tool. Needs `server`.
   * Defaults to `shouldHintFeedback`, which skips upstream HTTP 4xx and JSON-RPC client errors.
   * Pass a function to choose per failure, or `false` to turn the hints off.
   *
   * @deprecated Use `mcpFeedbackIntegration`, which takes the same option.
   */
  errorHints?: boolean | ErrorHintFilter | undefined;
}

interface McpServerWithClient {
  server?: { getClientVersion?: () => { name?: string } | undefined };
}

interface FeedbackToolResultBase {
  content: Array<{ type: 'text'; text: string }>;
  // MCP SDKs type tool results with an index signature, so a handler without one is not assignable.
  [key: string]: unknown;
}

/**
 * What the feedback tool's handler returns: an error, or the sent report's ID as `structuredContent`.
 * Two shapes, because MCP SDK v2 only accepts a handler for a tool with an `outputSchema` if every success carries
 * `structuredContent` and every error sets `isError: true`.
 */
export type FeedbackToolResult =
  | (FeedbackToolResultBase & { isError: true })
  | (FeedbackToolResultBase & { isError?: false; structuredContent: { feedbackId: string } });

/**
 * A feedback tool to register on an MCP server: `server.registerTool(tool.name, tool.config, tool.handler)`.
 */
export interface FeedbackToolDefinition {
  name: string;
  config: {
    title: string;
    description: string;
    inputSchema: typeof feedbackInputSchema;
    outputSchema: typeof feedbackOutputSchema;
    annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  };
  /**
   * `context` is the handler context MCP SDK v2 passes, used to read the agent's name.
   */
  handler: (input: AgentFeedback, context?: unknown) => FeedbackToolResult;
}

const CLIENT_INFO_META_KEY = 'io.modelcontextprotocol/clientInfo';

/**
 * Creates a tool that lets agents report friction with an MCP server's tools, for servers that register tools
 * themselves, such as through a catalog. Reports are sent to Sentry as User Feedback, tagged with `feedback.kind`,
 * `feedback.impact` and `feedback.tool`. `feedbackHint` and `withFeedbackHint` then use its name and `serverName`.
 *
 * It only builds the tool: register it yourself, and add hints to your errors with `feedbackHint`. For an MCP SDK
 * `McpServer`, use `mcpFeedbackIntegration` instead, which does both for you.
 *
 * @example
 * ```ts
 * const tool = createFeedbackTool({ serverName: 'Acme' });
 * server.registerTool(tool.name, tool.config, tool.handler);
 * ```
 */
export function createFeedbackTool(options: CreateFeedbackToolOptions = {}): FeedbackToolDefinition {
  // oxlint-disable-next-line typescript/no-deprecated
  const server: McpServerWithClient | undefined = options.server;
  const name = options.name ?? DEFAULT_FEEDBACK_TOOL_NAME;
  const recipient = options.serverName ? `the ${options.serverName} team` : undefined;

  const handler = (input: AgentFeedback, context?: unknown): FeedbackToolResult => {
    const result = captureAgentFeedback(input, {
      clientName: getClientName(server, context),
      scrub: options.scrub,
    });

    if (!result.ok) {
      return { isError: true, content: [{ type: 'text', text: result.error }] };
    }

    return {
      content: [{ type: 'text', text: `Feedback sent (ID ${result.feedbackId}).` }],
      structuredContent: { feedbackId: result.feedbackId },
    };
  };

  const registered = { name, recipient, server };
  setRegisteredFeedbackTool(registered, handler);

  // oxlint-disable-next-line typescript/no-deprecated
  addErrorHints(registered, options.errorHints);

  return {
    name,
    config: {
      title: 'Submit Feedback',
      description: options.description ?? getFeedbackToolDescription(options),
      inputSchema: feedbackInputSchema,
      outputSchema: feedbackOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handler,
  };
}

// MCP SDK v2 deprecates `getClientVersion()` in favor of the per-request envelope, which 2026-07-28 requests carry.
// The span from `wrapMcpServerWithSentry` covers catalogs that call the handler with their own context, when sampled.
function getClientName(server: McpServerWithClient | undefined, context: unknown): string | undefined {
  const envelope = isObjectLike(context) && isObjectLike(context['mcpReq']) ? context['mcpReq']['envelope'] : undefined;
  const clientInfo = isObjectLike(envelope) ? envelope[CLIENT_INFO_META_KEY] : undefined;
  if (isObjectLike(clientInfo) && typeof clientInfo['name'] === 'string') {
    return clientInfo['name'];
  }

  const serverClientName = server?.server?.getClientVersion?.()?.name;
  if (serverClientName) {
    return serverClientName;
  }

  const span = getActiveSpan();
  const spanClientName = span ? spanToJSON(span).attributes[MCP_CLIENT_NAME] : undefined;

  return typeof spanClientName === 'string' ? spanClientName : undefined;
}
