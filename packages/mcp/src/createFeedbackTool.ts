import type { AgentFeedback } from './feedback';
import {
  captureAgentFeedback,
  DEFAULT_FEEDBACK_TOOL_NAME,
  feedbackInputSchema,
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
   * The MCP server the tool is registered on. Each report then names the agent that sent it.
   */
  server?: object;
}

/**
 * What the feedback tool's handler returns.
 */
export interface FeedbackToolResult {
  content: Array<{ type: 'text'; text: string }>;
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
    annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  };
  handler: (input: AgentFeedback) => FeedbackToolResult;
}

/**
 * Creates a tool that lets agents report friction with an MCP server's tools, for servers that register tools
 * themselves, such as through a catalog. Reports are sent to Sentry as User Feedback, tagged with `feedback.kind`,
 * `feedback.impact` and `feedback.tool`. `feedbackHint` and `withFeedbackHint` then use its name and `serverName`.
 *
 * Unlike `addFeedbackTool`, it does not add hints to the errors of the server's other tools.
 *
 * @example
 * ```ts
 * const tool = createFeedbackTool({ serverName: 'Acme', server });
 * server.registerTool(tool.name, tool.config, tool.handler);
 * ```
 */
export function createFeedbackTool(options: CreateFeedbackToolOptions = {}): FeedbackToolDefinition {
  const tool = buildFeedbackTool(options);
  setRegisteredFeedbackTool(tool.name, getRecipient(options));

  return tool;
}

/**
 * Builds the feedback tool without making it the default for `feedbackHint`, for `addFeedbackTool`, which does that
 * only once the tool is registered.
 */
export function buildFeedbackTool(options: CreateFeedbackToolOptions): FeedbackToolDefinition {
  const server: { server?: { getClientVersion?: () => { name?: string } | undefined } } | undefined = options.server;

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

    return { content: [{ type: 'text', text: `Feedback sent (ID ${result.feedbackId}).` }] };
  };

  return {
    name: options.name ?? DEFAULT_FEEDBACK_TOOL_NAME,
    config: {
      title: 'Submit Feedback',
      description: options.description ?? getFeedbackToolDescription(options),
      inputSchema: feedbackInputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    handler,
  };
}

/**
 * Returns who the hints tell the agent to report to.
 */
export function getRecipient(options: CreateFeedbackToolOptions): string | undefined {
  return options.serverName ? `the ${options.serverName} maintainers` : undefined;
}
