import type { ErrorHintFilter } from './errorHints';
import { addErrorHints } from './errorHints';
import type { AgentFeedback } from './feedback';
import {
  captureAgentFeedback,
  DEFAULT_FEEDBACK_TOOL_NAME,
  feedbackInputSchema,
  feedbackOutputSchema,
  getFeedbackToolDescription,
  isFeedbackAvailable,
  setRegisteredFeedbackTool,
} from './feedback';

/**
 * Options for `createFeedbackTool`.
 */
export interface CreateFeedbackToolOptions {
  /**
   * Names the server in the tool description and in the hints, which then say
   * "report it to the {serverName} maintainers". Defaults to "this MCP server".
   */
  serverName?: string;
  /**
   * Name of the tool. Defaults to `submit_feedback`.
   */
  name?: string;
  /**
   * Replaces the default tool description.
   */
  description?: string;
  /**
   * Extra scrubbing applied to each report's message. See `captureAgentFeedback`.
   */
  scrub?: (message: string) => string;
  /**
   * The MCP server the tool is registered on. Each report then names the agent that sent it, and the server's
   * other tools get error hints.
   */
  server?: object;
  /**
   * Whether failed calls to the server's other tools point the agent at the feedback tool. Needs `server`.
   * Defaults to `shouldHintFeedback`, which skips upstream HTTP 4xx and JSON-RPC client errors.
   * Pass a function to choose per failure, or `false` to turn the hints off.
   */
  errorHints?: boolean | ErrorHintFilter;
}

interface McpServerWithClient {
  server?: { getClientVersion?: () => { name?: string } | undefined };
}

/**
 * What the feedback tool's handler returns.
 */
export interface FeedbackToolResult {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent?: { feedbackId: string };
  isError?: boolean;
  // MCP SDKs type tool results with an index signature, so a handler without one is not assignable.
  [key: string]: unknown;
}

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
  handler: (input: AgentFeedback) => FeedbackToolResult;
}

/**
 * Creates a tool that lets agents report friction with an MCP server's tools, for servers that register tools
 * themselves, such as through a catalog. Reports are sent to Sentry as User Feedback, tagged with `feedback.kind`,
 * `feedback.impact` and `feedback.tool`. `feedbackHint` and `withFeedbackHint` then use its name and `serverName`.
 *
 * With `server`, errors from the server's other tools also tell the agent about the feedback tool, like
 * `addFeedbackTool`, unless `errorHints` is `false`.
 *
 * @example
 * ```ts
 * const tool = createFeedbackTool({ serverName: 'Acme', server });
 * server.registerTool(tool.name, tool.config, tool.handler);
 * ```
 */
export function createFeedbackTool(options: CreateFeedbackToolOptions = {}): FeedbackToolDefinition {
  const server: McpServerWithClient | undefined = options.server;
  const name = options.name ?? DEFAULT_FEEDBACK_TOOL_NAME;
  const recipient = options.serverName ? `the ${options.serverName} maintainers` : undefined;

  const handler = (input: AgentFeedback): FeedbackToolResult => {
    if (!isFeedbackAvailable()) {
      return { isError: true, content: [{ type: 'text', text: "Feedback isn't available on this server." }] };
    }

    const result = captureAgentFeedback(input, {
      clientName: server?.server?.getClientVersion?.()?.name,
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

  setRegisteredFeedbackTool(name, recipient);

  if (options.server && options.errorHints !== false) {
    addErrorHints(
      options.server as Record<string, unknown>,
      name,
      recipient,
      typeof options.errorHints === 'function' ? options.errorHints : undefined,
    );
  }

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
