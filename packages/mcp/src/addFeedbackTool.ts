import { debug } from '@sentry/core';
import { DEBUG_BUILD } from './debug-build';
import type { ErrorHintFilter } from './errorHints';
import { addErrorHints } from './errorHints';
import type { AgentFeedback, FeedbackToolDescriptionOptions } from './feedback';
import {
  captureAgentFeedback,
  DEFAULT_FEEDBACK_TOOL_NAME,
  feedbackHint,
  feedbackInputSchema,
  getFeedbackToolDescription,
  isFeedbackAvailable,
} from './feedback';

type ToolResult = {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
};

// The public parameter is `object`, like `wrapMcpServerWithSentry`, so any MCP SDK version's server is accepted.
interface McpServerLike {
  registerTool?: (
    name: string,
    config: Record<string, unknown>,
    handler: (args: AgentFeedback) => ToolResult,
  ) => unknown;
  tool?: (
    name: string,
    description: string,
    inputSchema: Record<string, unknown>,
    handler: (args: AgentFeedback) => ToolResult,
  ) => unknown;
  server?: { getClientVersion?: () => { name?: string } | undefined };
}

/**
 * Options for `addFeedbackTool`.
 */
export interface AddFeedbackToolOptions extends FeedbackToolDescriptionOptions {
  /**
   * Names the server in the tool description and in the error hints, which then say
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
   * Whether failed calls to the server's other tools point the agent at the feedback tool.
   * Defaults to `shouldHintFeedback`, which skips upstream HTTP 4xx and JSON-RPC client errors.
   * Pass a function to choose per failure, or `false` to turn the hints off.
   */
  errorHints?: boolean | ErrorHintFilter;
}

/**
 * What `addFeedbackTool` returns, for pointing agents at the feedback tool from results that are not errors.
 */
export interface FeedbackTool {
  /**
   * Returns the sentence that points the agent at the feedback tool, using its name and `serverName`.
   * Empty while Sentry has no client. `condition` defaults to "If this keeps failing after you adjust your request".
   */
  hint(condition?: string): string;
  /**
   * Returns a copy of `result` with the hint as an extra text block. `structuredContent` and the existing
   * content are left as they are, and the result is returned unchanged while Sentry has no client.
   */
  withHint<T extends { content?: unknown[] }>(result: T, condition?: string): T;
}

/**
 * The feedback tool from the last `addFeedbackTool` call. A process runs one server config, so the last call wins.
 */
let registeredTool: { name: string; recipient: string | undefined } | undefined;

/**
 * Returns a copy of `result` with a hint that points the agent at the tool `addFeedbackTool` registered, as an extra
 * text block. `structuredContent` and the existing content are left as they are. The result is returned unchanged
 * before `addFeedbackTool` registers the tool and while Sentry has no client.
 * `condition` defaults to "If this keeps failing after you adjust your request".
 *
 * @example
 * ```ts
 * // In a tool whose search came back empty
 * return withFeedbackHint({ content }, 'If this stays empty after you broaden the query');
 * ```
 */
export function withFeedbackHint<T extends { content?: unknown[] }>(result: T, condition?: string): T {
  const text = registeredTool
    ? feedbackHint({ condition, toolName: registeredTool.name, recipient: registeredTool.recipient })
    : '';

  return appendHint(result, text);
}

/**
 * Registers a tool on an MCP server that lets agents report friction with the server's tools.
 * Reports are sent to Sentry as User Feedback, tagged with `feedback.kind`, `feedback.impact` and `feedback.tool`.
 *
 * Errors from the server's other tools also tell the agent about the feedback tool, unless `errorHints` is `false`.
 * Successful results are never modified; use `withFeedbackHint`, or the returned `hint` or `withHint`, to add the hint to those yourself.
 * It can be called before `Sentry.init()`: without a client, the tool returns an error and other tools' errors get no hint.
 *
 * @example
 * ```ts
 * const server = Sentry.wrapMcpServerWithSentry(new McpServer({ name: 'acme', version: '1.0.0' }));
 * addFeedbackTool(server, { serverName: 'Acme' });
 *
 * // In a tool whose search came back empty
 * return withFeedbackHint({ content }, 'If this stays empty after you broaden the query');
 * ```
 */
export function addFeedbackTool(mcpServer: object, options: AddFeedbackToolOptions = {}): FeedbackTool {
  const server = mcpServer as McpServerLike;

  const name = options.name ?? DEFAULT_FEEDBACK_TOOL_NAME;
  const description = options.description ?? getFeedbackToolDescription(options);
  const recipient = options.serverName ? `the ${options.serverName} maintainers` : undefined;

  const handler = (args: AgentFeedback): ToolResult => {
    if (!isFeedbackAvailable()) {
      return { isError: true, content: [{ type: 'text', text: "Feedback isn't available on this server." }] };
    }

    const result = captureAgentFeedback(args, {
      clientName: server.server?.getClientVersion?.()?.name,
      scrub: options.scrub,
    });

    if (!result.ok) {
      return { isError: true, content: [{ type: 'text', text: result.error }] };
    }

    return { content: [{ type: 'text', text: `Feedback sent (ID ${result.feedbackId}).` }] };
  };

  const registered = registerTool(server, name, description, handler);
  const hint = (condition?: string): string =>
    registered ? feedbackHint({ condition, toolName: name, recipient }) : '';
  const withHint = <T extends { content?: unknown[] }>(result: T, condition?: string): T =>
    appendHint(result, hint(condition));

  if (!registered) {
    DEBUG_BUILD &&
      debug.warn('[MCP] Could not register the feedback tool: the server has no `registerTool` or `tool` method.');
    return { hint, withHint };
  }

  registeredTool = { name, recipient };

  if (options.errorHints !== false) {
    addErrorHints(
      mcpServer as Record<string, unknown>,
      name,
      recipient,
      typeof options.errorHints === 'function' ? options.errorHints : undefined,
    );
  }

  return { hint, withHint };
}

function appendHint<T extends { content?: unknown[] }>(result: T, text: string): T {
  return text ? { ...result, content: [...(result.content ?? []), { type: 'text', text }] } : result;
}

function registerTool(
  server: McpServerLike,
  name: string,
  description: string,
  handler: (args: AgentFeedback) => ToolResult,
): boolean {
  if (typeof server.registerTool === 'function') {
    server.registerTool(
      name,
      {
        title: 'Submit Feedback',
        description,
        inputSchema: feedbackInputSchema,
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
      },
      handler,
    );

    return true;
  }

  if (typeof server.tool === 'function') {
    server.tool(name, description, feedbackInputSchema, handler);

    return true;
  }

  return false;
}
