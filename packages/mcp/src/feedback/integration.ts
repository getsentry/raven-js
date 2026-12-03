import type { IntegrationFn } from '@sentry/core';
import { consoleSandbox, defineIntegration, getClient, isObjectLike } from '@sentry/core';
import { addFeedbackTool } from './addFeedbackTool';
import type { FeedbackToolOptions } from './createFeedbackTool';
import type { ErrorHintFilter } from './errorHints';

const INTEGRATION_NAME = 'McpFeedback';

/**
 * Options for `mcpFeedbackIntegration`.
 */
export interface McpFeedbackIntegrationOptions extends FeedbackToolOptions {
  /**
   * Whether failed calls to the server's other tools point the agent at the feedback tool.
   * Defaults to `shouldHintFeedback`, which skips upstream HTTP 4xx and JSON-RPC client errors.
   * Pass a function to choose per failure, or `false` to turn the hints off.
   */
  errorHints?: boolean | ErrorHintFilter | undefined;
}

const _mcpFeedbackIntegration = ((options: McpFeedbackIntegrationOptions = {}) => {
  return {
    name: INTEGRATION_NAME,
    setup(client) {
      // A second copy of `@sentry/core` keeps its scopes apart, so it would see no client and every report would fail.
      if (getClient() !== client) {
        consoleSandbox(() => {
          console.warn(
            '[Sentry] `mcpFeedbackIntegration` is off: `@sentry/mcp` is on a different version than your Sentry SDK. Keep all `@sentry/*` packages on the same version.',
          );
        });
        return;
      }

      client.on('afterWrapMcpServer', server => {
        // oxlint-disable-next-line typescript/no-deprecated
        addFeedbackTool(server, { ...options, serverName: options.serverName ?? getServerName(server) });
      });
    },
  };
}) satisfies IntegrationFn;

/**
 * Adds a tool that lets agents report friction with the server's tools to every MCP SDK `McpServer` that
 * `wrapMcpServerWithSentry` wraps, automatically or by hand. Reports are sent to Sentry as User Feedback, tagged with
 * `feedback.kind`, `feedback.impact` and `feedback.tool`.
 *
 * Errors from the server's other tools also tell the agent about the feedback tool, unless `errorHints` is `false`.
 * Successful results are never modified; use `withFeedbackHint` to add the hint to those yourself.
 * Without a DSN the integration does not set up, so no tool is added. `serverName` defaults to the server's title or
 * name. A server that already has a tool with the feedback tool's name is left as it is.
 *
 * @example
 * ```ts
 * Sentry.init({
 *   dsn,
 *   integrations: [mcpFeedbackIntegration({ serverName: 'Acme' })],
 * });
 *
 * // Wrapped automatically, or with `Sentry.wrapMcpServerWithSentry(server)`.
 * const server = new McpServer({ name: 'acme', version: '1.0.0' });
 * ```
 */
export const mcpFeedbackIntegration = defineIntegration(_mcpFeedbackIntegration);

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
