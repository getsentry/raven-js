import {
  captureFeedback,
  getClient,
  getCombinedScopeData,
  getCurrentScope,
  getIsolationScope,
  getOriginalFunction,
  isObjectLike,
  withScope,
} from '@sentry/core';
import * as z from 'zod/v4';

/**
 * The feedback tool's name when no other is given.
 */
export const DEFAULT_FEEDBACK_TOOL_NAME = 'submit_feedback';

// Sentry rejects User Feedback messages over 4096 code points; slicing UTF-16 units stays under that.
const MAX_FEEDBACK_MESSAGE_LENGTH = 4096;

// Filler agents have sent instead of a real report.
const PLACEHOLDER_DESCRIPTIONS = new Set([
  '',
  'na',
  'none',
  'noop',
  'null',
  'placeholder',
  'tbd',
  'test',
  'todo',
  'undefined',
]);

const SCRUB_PATTERNS: Array<[RegExp, string]> = [
  // OpenAI (`sk-…`, `sk-proj-…`, `sk-svcacct-…`) and Anthropic (`sk-ant-…`) keys
  [/\bsk-[A-Za-z0-9_-]{20,}/g, '[REDACTED_API_KEY]'],
  [/\bBearer\s+[a-zA-Z0-9\-._~+/]+={0,}/g, 'Bearer [REDACTED_TOKEN]'],
  [/\bsntrys_[a-zA-Z0-9_]+\b/g, '[REDACTED_SENTRY_TOKEN]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[REDACTED_EMAIL]'],
];

/**
 * The arguments an agent passes to the feedback tool.
 */
export interface AgentFeedback {
  task: string;
  kind: 'missing' | 'broken' | 'confusing' | 'idea';
  impact: 'blocked' | 'worked_around' | 'friction';
  description: string;
  toolName?: string | undefined;
}

/**
 * Input schema of the feedback tool, as a zod raw shape.
 */
export const feedbackInputSchema = {
  task: z.string().trim().min(1).max(200).describe('A short phrase naming what the user asked you to do.'),
  kind: z
    .enum(['missing', 'broken', 'confusing', 'idea'])
    .describe(
      'missing: no tool could do it; broken: a tool failed or returned something wrong; confusing: a tool or its docs were unclear; idea: a suggestion.',
    ),
  impact: z
    .enum(['blocked', 'worked_around', 'friction'])
    .describe(
      'blocked: you could not finish; worked_around: you finished another way; friction: you finished, but it was harder than it should be.',
    ),
  description: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .describe('What you tried, including tool calls and any error, and what went wrong.'),
  toolName: z.string().trim().max(100).optional().describe('The tool the feedback is about, if any.'),
};

/**
 * Output schema of the feedback tool, as a zod raw shape.
 */
export const feedbackOutputSchema = {
  feedbackId: z.string().describe('ID of the feedback sent to Sentry.'),
};

/**
 * Options for `getFeedbackToolDescription`.
 */
export interface FeedbackToolDescriptionOptions {
  /**
   * Names the server in the description. Defaults to "this MCP server".
   */
  serverName?: string | undefined;
}

/**
 * Returns the feedback tool's description.
 */
export function getFeedbackToolDescription(options: FeedbackToolDescriptionOptions = {}): string {
  const server = options.serverName ? `the ${options.serverName} server` : 'this MCP server';

  return (
    `Report friction with ${server} to its maintainers: a missing tool, a tool that failed or returned wrong data, a confusing tool, or an idea. ` +
    `Call it at most once per task, only when one of its tools was missing, failed, or got in the way. ` +
    'Skip it if the task went fine or did not need this server; never use it to log progress or to test it. ' +
    'Do not include secrets or personal data.'
  );
}

/**
 * Options for `captureAgentFeedback`.
 */
export interface CaptureAgentFeedbackOptions {
  /**
   * Name of the agent client that sent the report, for example `cursor`. Shown as the feedback's name.
   */
  clientName?: string | undefined;
  /**
   * ID of the user the agent acts for. Defaults to the user set on the scope.
   * Left out of the feedback's name when `dataCollection.userInfo` is `false`.
   */
  userId?: string | undefined;
  /**
   * Runs after the built-in token and email scrubbing. Feedback events skip `beforeSend`, so remove sensitive data here.
   */
  scrub?: ((message: string) => string) | undefined;
}

/**
 * Result of `captureAgentFeedback`.
 */
export type CaptureAgentFeedbackResult = { ok: true; feedbackId: string } | { ok: false; error: string };

/**
 * Whether the feedback tool can deliver reports, which needs a Sentry client with a DSN.
 */
export function isFeedbackAvailable(): boolean {
  return !!getClient()?.getDsn();
}

/**
 * Sends a report the agent made through the feedback tool to Sentry as User Feedback.
 *
 * Returns an error for the agent instead while Sentry has no client, since the report would be dropped, and when the
 * description is filler, such as `test` or `N/A`.
 */
export function captureAgentFeedback(
  feedback: AgentFeedback,
  options: CaptureAgentFeedbackOptions = {},
): CaptureAgentFeedbackResult {
  if (!isFeedbackAvailable()) {
    return { ok: false, error: "Feedback isn't available on this server." };
  }

  if (isPlaceholder(feedback.description)) {
    return {
      ok: false,
      error:
        '`description` is a placeholder. Describe what you tried and what went wrong, or skip this tool if there is nothing to report.',
    };
  }

  const lines = [`Task: ${feedback.task}`];
  if (feedback.toolName) {
    lines.push(`Tool: ${feedback.toolName}`);
  }
  lines.push('', feedback.description);

  let message = scrubSensitiveText(lines.join('\n'));
  if (options.scrub) {
    message = options.scrub(message);
  }

  const feedbackId = captureFeedback({
    source: 'mcp_agent',
    name: getFeedbackName(options),
    message: message.slice(0, MAX_FEEDBACK_MESSAGE_LENGTH),
    tags: {
      'feedback.kind': feedback.kind,
      'feedback.impact': feedback.impact,
      ...(feedback.toolName ? { 'feedback.tool': feedback.toolName } : {}),
    },
  });

  return { ok: true, feedbackId };
}

/**
 * The feedback tool `addFeedbackTool` or `createFeedbackTool` made, as the hints name it.
 */
export interface RegisteredFeedbackTool {
  name: string;
  recipient: string | undefined;
  server: object | undefined;
}

/**
 * The feedback tool from the last `addFeedbackTool` or `createFeedbackTool` call. Used outside the tool calls of a
 * server that has one, where the last call wins.
 */
let registeredTool: RegisteredFeedbackTool | undefined;

// Scope metadata is copied when the handler forks the scope (e.g. `startSpan`) and is dropped before events are sent.
const FEEDBACK_TOOL_METADATA_KEY = 'mcpFeedbackTool';

/**
 * Every feedback tool by its handler, to find the one registered on the server of the current request.
 */
const feedbackToolsByHandler = new WeakMap<object, RegisteredFeedbackTool>();

/**
 * Records the tool `addFeedbackTool` or `createFeedbackTool` made, so `feedbackHint` and `withFeedbackHint` use it.
 */
export function setRegisteredFeedbackTool(tool: RegisteredFeedbackTool, handler: object): void {
  registeredTool = tool;
  feedbackToolsByHandler.set(handler, tool);
}

/**
 * Runs a tool call of the feedback tool's server, so `feedbackHint` and `withFeedbackHint` inside it use that server's
 * feedback tool even when several servers have one.
 */
export function withFeedbackTool<T>(tool: RegisteredFeedbackTool, callback: () => T): T {
  return withScope(scope => {
    scope.setSDKProcessingMetadata({ [FEEDBACK_TOOL_METADATA_KEY]: tool });

    return callback();
  });
}

function getFeedbackTool(): RegisteredFeedbackTool | undefined {
  const scopeTool = getCurrentScope().getScopeData().sdkProcessingMetadata[FEEDBACK_TOOL_METADATA_KEY];

  return (scopeTool as RegisteredFeedbackTool | undefined) ?? getRequestServerFeedbackTool() ?? registeredTool;
}

/**
 * The feedback tool registered on the server handling the current request, which `wrapMcpServerWithSentry` keeps on
 * the request's isolation scope. Covers `createFeedbackTool`, whose tool calls run without `withFeedbackTool`.
 */
function getRequestServerFeedbackTool(): RegisteredFeedbackTool | undefined {
  const request = getIsolationScope().getScopeData().sdkProcessingMetadata['mcpRequest'];
  const server = isObjectLike(request) && isObjectLike(request['server']) ? request['server'] : undefined;
  // Private in both MCP SDKs. `wrapMcpServerWithSentry` relies on the same map.
  const tools = server?.['_registeredTools'];
  if (!isObjectLike(tools)) {
    return undefined;
  }

  for (const entry of Object.values(tools)) {
    // `handler` in MCP SDK v2 and v1, `callback` in v1 before 1.24.0. Unwrapped from `wrapMcpServerWithSentry`'s wrapper.
    const callback = isObjectLike(entry) ? (entry['handler'] ?? entry['callback']) : undefined;
    const tool =
      typeof callback === 'function'
        ? feedbackToolsByHandler.get(getOriginalFunction(callback) ?? callback)
        : undefined;
    if (tool) {
      return { ...tool, server };
    }
  }

  return undefined;
}

/**
 * Whether the tool is registered and enabled on the server, so agents can call it.
 * Both MCP SDKs skip tools with `enabled: false` in `tools/list` and `tools/call`.
 * True without a server, or for one that does not keep its tools in `_registeredTools`.
 */
export function isFeedbackToolVisible(server: object | undefined, name: string): boolean {
  // Private in both MCP SDKs. `wrapMcpServerWithSentry` relies on the same map.
  const tools = (server as Record<string, unknown> | undefined)?.['_registeredTools'];
  if (!isObjectLike(tools)) {
    return true;
  }

  const tool = tools[name];

  return isObjectLike(tool) && tool['enabled'] !== false;
}

/**
 * Returns the sentence that points the agent at the tool `addFeedbackTool` or `createFeedbackTool` made, for tool errors.
 * Empty until one of them made the tool, while Sentry has no client, and while the tool is not registered or is
 * disabled on the server given to them, so agents are never sent to a tool they cannot call.
 * `condition` defaults to "If this keeps failing after you adjust your request".
 *
 * @example
 * ```ts
 * throw new Error(`Index is rebuilding. ${feedbackHint('If this keeps failing after the rebuild')}`);
 * ```
 */
export function feedbackHint(condition?: string): string {
  const tool = getFeedbackTool();
  if (!tool || !isFeedbackAvailable() || !isFeedbackToolVisible(tool.server, tool.name)) {
    return '';
  }

  return formatFeedbackHint(tool.name, tool.recipient, condition);
}

/**
 * Builds the hint for a given tool, without checking that feedback is available.
 */
export function formatFeedbackHint(
  toolName: string,
  recipient = "this server's team",
  condition = 'If this keeps failing after you adjust your request',
): string {
  return `${condition}, report it to ${recipient} with \`${toolName}\`.`;
}

/**
 * Returns a copy of `result` with `feedbackHint` as an extra text block. `structuredContent` and the existing content
 * are left as they are. The result is returned unchanged when `feedbackHint` is empty.
 *
 * @example
 * ```ts
 * // In a tool whose search came back empty
 * return withFeedbackHint({ content }, 'If this stays empty after you broaden the query');
 * ```
 */
export function withFeedbackHint<T extends { content?: unknown[] }>(result: T, condition?: string): T {
  const text = feedbackHint(condition);

  return text ? { ...result, content: [...(result.content ?? []), { type: 'text', text }] } : result;
}

function isPlaceholder(text: string): boolean {
  return PLACEHOLDER_DESCRIPTIONS.has(text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
}

function scrubSensitiveText(text: string): string {
  return SCRUB_PATTERNS.reduce((scrubbed, [pattern, replacement]) => scrubbed.replace(pattern, replacement), text);
}

// Without a name, the feedback list shows "Anonymous User".
function getFeedbackName(options: CaptureAgentFeedbackOptions): string {
  const agent = options.clientName ? `MCP agent (${options.clientName})` : 'MCP agent';
  if (!getClient()?.getDataCollectionOptions().userInfo) {
    return agent;
  }

  const userId = options.userId ?? getCombinedScopeData(getIsolationScope(), getCurrentScope()).user.id;

  return userId ? `${agent} for user ${userId}` : agent;
}
