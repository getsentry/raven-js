import { debug } from '@sentry/core';
import type { CreateFeedbackToolOptions, FeedbackToolDefinition } from './createFeedbackTool';
import { buildFeedbackTool, getRecipient } from './createFeedbackTool';
import { DEBUG_BUILD } from './debug-build';
import type { ErrorHintFilter } from './errorHints';
import { addErrorHints } from './errorHints';
import { setRegisteredFeedbackTool } from './feedback';

// The public parameter is `object`, like `wrapMcpServerWithSentry`, so any MCP SDK version's server is accepted.
interface McpServerLike {
  registerTool?: (
    name: string,
    config: FeedbackToolDefinition['config'],
    handler: FeedbackToolDefinition['handler'],
  ) => unknown;
  tool?: (
    name: string,
    description: string,
    inputSchema: FeedbackToolDefinition['config']['inputSchema'],
    handler: FeedbackToolDefinition['handler'],
  ) => unknown;
}

/**
 * Options for `addFeedbackTool`.
 */
export interface AddFeedbackToolOptions extends Omit<CreateFeedbackToolOptions, 'server'> {
  /**
   * Whether failed calls to the server's other tools point the agent at the feedback tool.
   * Defaults to `shouldHintFeedback`, which skips upstream HTTP 4xx and JSON-RPC client errors.
   * Pass a function to choose per failure, or `false` to turn the hints off.
   */
  errorHints?: boolean | ErrorHintFilter;
}

/**
 * Registers a tool on an MCP server that lets agents report friction with the server's tools.
 * Reports are sent to Sentry as User Feedback, tagged with `feedback.kind`, `feedback.impact` and `feedback.tool`.
 *
 * Errors from the server's other tools also tell the agent about the feedback tool, unless `errorHints` is `false`.
 * Successful results are never modified; use `withFeedbackHint` to add the hint to those yourself.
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
export function addFeedbackTool(mcpServer: object, options: AddFeedbackToolOptions = {}): void {
  const tool = buildFeedbackTool({ ...options, server: mcpServer });

  if (!registerTool(mcpServer, tool)) {
    DEBUG_BUILD &&
      debug.warn('[MCP] Could not register the feedback tool: the server has no `registerTool` or `tool` method.');
    return;
  }

  const recipient = getRecipient(options);
  setRegisteredFeedbackTool(tool.name, recipient);

  if (options.errorHints !== false) {
    addErrorHints(
      mcpServer as Record<string, unknown>,
      tool.name,
      recipient,
      typeof options.errorHints === 'function' ? options.errorHints : undefined,
    );
  }
}

function registerTool(server: McpServerLike, tool: FeedbackToolDefinition): boolean {
  if (typeof server.registerTool === 'function') {
    server.registerTool(tool.name, tool.config, tool.handler);

    return true;
  }

  if (typeof server.tool === 'function') {
    server.tool(tool.name, tool.config.description, tool.config.inputSchema, tool.handler);

    return true;
  }

  return false;
}
