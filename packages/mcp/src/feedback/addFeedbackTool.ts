import { debug, isObjectLike } from '@sentry/core';
import type { FeedbackToolDefinition } from './createFeedbackTool';
import { createFeedbackTool } from './createFeedbackTool';
import { DEBUG_BUILD } from '../debug-build';
import { DEFAULT_FEEDBACK_TOOL_NAME } from './captureFeedback';
import type { McpFeedbackIntegrationOptions } from './integration';

// The public parameter is `object`, like `wrapMcpServerWithSentry`, so any MCP SDK version's server is accepted.
interface McpServerLike {
  registerTool?: (
    name: string,
    config: FeedbackToolDefinition['config'],
    handler: FeedbackToolDefinition['handler'],
  ) => unknown;
  // Set in the constructor of every MCP SDK `McpServer`, so it tells one apart from another server's `registerTool`.
  _registeredTools?: unknown;
}

/**
 * Options for `addFeedbackTool`.
 */
export type AddFeedbackToolOptions = McpFeedbackIntegrationOptions;

/**
 * Registers a tool on an MCP server that lets agents report friction with the server's tools.
 * Reports are sent to Sentry as User Feedback, tagged with `feedback.kind`, `feedback.impact` and `feedback.tool`.
 *
 * Errors from the server's other tools also tell the agent about the feedback tool, unless `errorHints` is `false`.
 * Successful results are never modified; use `withFeedbackHint` to add the hint to those yourself.
 * `serverName` defaults to the server's title or name.
 * It can be called before `Sentry.init()`: without a client, the tool returns an error and other tools' errors get no hint.
 * Does nothing when the server already has a tool with that name, such as one `mcpFeedbackIntegration` registered.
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
  if (typeof server.registerTool !== 'function' || !isObjectLike(server._registeredTools)) {
    DEBUG_BUILD && debug.warn('[MCP] Could not register the feedback tool: the server is not an MCP SDK `McpServer`.');
    return;
  }

  const name = options.name ?? DEFAULT_FEEDBACK_TOOL_NAME;
  if (name in server._registeredTools) {
    DEBUG_BUILD && debug.log(`[MCP] Skipped the feedback tool: the server already has a tool named \`${name}\`.`);
    return;
  }

  const tool = createFeedbackTool({
    ...options,
    serverName: options.serverName ?? getServerName(mcpServer),
    // oxlint-disable-next-line typescript/no-deprecated
    server: mcpServer,
  });
  server.registerTool(tool.name, tool.config, tool.handler);
}

// Private in both MCP SDKs: the `serverInfo` passed to the `McpServer` constructor.
function getServerName(server: object): string | undefined {
  const protocol = (server as Record<string, unknown>)['server'];
  const serverInfo = isObjectLike(protocol) ? protocol['_serverInfo'] : undefined;
  if (!isObjectLike(serverInfo)) {
    return undefined;
  }

  const name = serverInfo['title'] ?? serverInfo['name'];

  return typeof name === 'string' && name ? name : undefined;
}
