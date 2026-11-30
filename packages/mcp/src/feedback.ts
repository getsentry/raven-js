import type { Scope } from '@sentry/core';
import { captureFeedback, getClient, getCombinedScopeData, getCurrentScope, getIsolationScope } from '@sentry/core';
import * as z from 'zod/v4';

/**
 * The tool name `addFeedbackTool` registers when no other name is given.
 */
export const DEFAULT_FEEDBACK_TOOL_NAME = 'submit_feedback';

// Sentry rejects User Feedback messages longer than 4096 code points. Slicing
// UTF-16 units keeps us at or under that.
const MAX_FEEDBACK_MESSAGE_LENGTH = 4096;

// Filler that agents have sent instead of a real report, compared after
// lowercasing and dropping everything but letters and digits.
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
   * Name of the MCP server, used in the description so the agent knows where the report goes.
   * Without it the description says "this MCP server".
   */
  serverName?: string;
}

/**
 * Returns the description of the feedback tool. It tells the agent to report only friction
 * with this server's tools, at most once per task.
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
   * Extra scrubbing applied to the message after the built-in token and email scrubbing.
   * Feedback events do not go through `beforeSend`, so this is the place to remove sensitive data.
   */
  scrub?: (message: string) => string;
  /**
   * Scope to capture the feedback on. Defaults to the current scope.
   */
  scope?: Scope;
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

  const scope = options.scope ?? getCurrentScope();
  const feedbackId = captureFeedback(
    {
      source: 'mcp_agent',
      name: getFeedbackName(options, scope),
      message: message.slice(0, MAX_FEEDBACK_MESSAGE_LENGTH),
      tags: {
        'feedback.kind': feedback.kind,
        'feedback.impact': feedback.impact,
        ...(feedback.toolName ? { 'feedback.tool': feedback.toolName } : {}),
      },
    },
    {},
    scope,
  );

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
   * Name of the registered feedback tool. Defaults to `submit_feedback`.
   */
  toolName?: string;
  /**
   * Whether the agent can call the feedback tool. Defaults to `isFeedbackAvailable()`.
   */
  available?: boolean;
  /**
   * Who the agent reports to. Defaults to "this server's maintainers".
   */
  recipient?: string;
}

/**
 * Returns a sentence to append to a tool error that likely comes from a bug in the server,
 * pointing the agent at the feedback tool. Returns an empty string when the tool is not available,
 * so the agent is never told about a tool it cannot call.
 */
export function feedbackHint(options: FeedbackHintOptions = {}): string {
  const available = options.available ?? isFeedbackAvailable();
  if (!available) {
    return '';
  }

  const condition = options.condition ?? 'If this keeps failing after you adjust your request';
  const recipient = options.recipient ?? "this server's maintainers";

  return `${condition}, report it to ${recipient} with \`${options.toolName ?? DEFAULT_FEEDBACK_TOOL_NAME}\`.`;
}

function isPlaceholder(text: string): boolean {
  return PLACEHOLDER_DESCRIPTIONS.has(text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
}

function scrubSensitiveText(text: string): string {
  return SCRUB_PATTERNS.reduce((scrubbed, [pattern, replacement]) => scrubbed.replace(pattern, replacement), text);
}

// The feedback list shows "Anonymous User" without a name, so name the agent and,
// when user info may be collected, the user it acts for.
function getFeedbackName(options: CaptureAgentFeedbackOptions, scope: Scope): string {
  const agent = options.clientName ? `MCP agent (${options.clientName})` : 'MCP agent';
  if (!getClient()?.getDataCollectionOptions().userInfo) {
    return agent;
  }

  const userId = options.userId ?? getCombinedScopeData(getIsolationScope(), scope).user.id;

  return userId ? `${agent} for user ${userId}` : agent;
}
