import { captureFeedback, getClient, getCombinedScopeData, getCurrentScope, getIsolationScope } from '@sentry/core';
import * as z from 'zod/v4';

/**
 * The tool name `addFeedbackTool` registers when no other name is given.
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
  [/\bsk-[a-zA-Z0-9]{48}\b/g, '[REDACTED_OPENAI_KEY]'],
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
  toolName?: string;
}

/**
 * Input schema of the feedback tool, as a zod raw shape. Pass it as `inputSchema` to `registerTool`.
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
 * Options for `getFeedbackToolDescription`.
 */
export interface FeedbackToolDescriptionOptions {
  /**
   * Names the server in the description. Defaults to "this MCP server".
   */
  serverName?: string;
}

/**
 * Returns the feedback tool's description.
 */
export function getFeedbackToolDescription(options: FeedbackToolDescriptionOptions = {}): string {
  const server = options.serverName ? `the ${options.serverName} MCP server` : 'this MCP server';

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
  clientName?: string;
  /**
   * ID of the user the agent acts for. Defaults to the user set on the scope.
   * Left out of the feedback's name when `dataCollection.userInfo` is `false`.
   */
  userId?: string;
  /**
   * Runs after the built-in token and email scrubbing. Feedback events skip `beforeSend`, so remove sensitive data here.
   */
  scrub?: (message: string) => string;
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
 * Returns an error for the agent instead when the description is filler, such as `test` or `N/A`.
 */
export function captureAgentFeedback(
  feedback: AgentFeedback,
  options: CaptureAgentFeedbackOptions = {},
): CaptureAgentFeedbackResult {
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
 * Options for `feedbackHint`.
 */
export interface FeedbackHintOptions {
  /**
   * When the agent should report it. Defaults to "If this keeps failing after you adjust your request".
   */
  condition?: string;
  /**
   * Name of the registered feedback tool. Defaults to the name from the last `addFeedbackTool` call, or `submit_feedback`.
   */
  toolName?: string;
  /**
   * Whether the agent can call the feedback tool. Defaults to whether Sentry has a client with a DSN.
   */
  available?: boolean;
  /**
   * Who the agent reports to. Defaults to "the {serverName} maintainers" from the last `addFeedbackTool` call,
   * or "this server's maintainers".
   */
  recipient?: string;
}

/**
 * The feedback tool from the last `addFeedbackTool` call. A process runs one server config, so the last call wins.
 */
let registeredTool: { name: string; recipient: string | undefined } | undefined;

/**
 * Records the tool `addFeedbackTool` registered, so `feedbackHint` and `withFeedbackHint` default to it.
 */
export function setRegisteredFeedbackTool(name: string, recipient: string | undefined): void {
  registeredTool = { name, recipient };
}

/**
 * Returns the sentence that points the agent at the feedback tool, for tool errors.
 * Empty when the tool is unavailable, so agents are never sent to a tool they cannot call.
 * Takes the condition, the condition and options, or just the options.
 *
 * @example
 * ```ts
 * throw new Error(`Index is rebuilding. ${feedbackHint('If this keeps failing after the rebuild')}`);
 * ```
 */
export function feedbackHint(condition?: string, options?: Omit<FeedbackHintOptions, 'condition'>): string;
export function feedbackHint(options: FeedbackHintOptions): string;
export function feedbackHint(conditionOrOptions?: string | FeedbackHintOptions, rest?: FeedbackHintOptions): string {
  const options =
    typeof conditionOrOptions === 'object' ? conditionOrOptions : { ...rest, condition: conditionOrOptions };
  const condition = options.condition ?? 'If this keeps failing after you adjust your request';
  const available = options.available ?? isFeedbackAvailable();
  if (!available) {
    return '';
  }

  const recipient = options.recipient ?? registeredTool?.recipient ?? "this server's maintainers";
  const toolName = options.toolName ?? registeredTool?.name ?? DEFAULT_FEEDBACK_TOOL_NAME;

  return `${condition}, report it to ${recipient} with \`${toolName}\`.`;
}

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
  const text = registeredTool ? feedbackHint(condition) : '';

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
