import { debug } from '@sentry/core';
import type { CreateFeedbackToolOptions, FeedbackToolDefinition } from './createFeedbackTool';
import { createFeedbackTool } from './createFeedbackTool';
import { DEBUG_BUILD } from './debug-build';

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
export type AddFeedbackToolOptions = Omit<CreateFeedbackToolOptions, 'server'>;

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
  const server: McpServerLike = mcpServer;
  if (typeof server.registerTool !== 'function' && typeof server.tool !== 'function') {
    DEBUG_BUILD &&
      debug.warn('[MCP] Could not register the feedback tool: the server has no `registerTool` or `tool` method.');
    return;
  }

  const tool = createFeedbackTool({ ...options, server: mcpServer });

  if (typeof server.registerTool === 'function') {
    server.registerTool(tool.name, tool.config, tool.handler);

    return;
  }

  server.tool?.(tool.name, tool.config.description, tool.config.inputSchema, tool.handler);
}
