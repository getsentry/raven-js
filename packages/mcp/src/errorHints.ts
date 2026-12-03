import type { Event, EventHint } from '@sentry/core';
import { fill, getGlobalScope, isError, isObjectLike } from '@sentry/core';
import type { RegisteredFeedbackTool } from './feedback';
import { formatFeedbackHint, isFeedbackAvailable, isFeedbackToolVisible, withFeedbackTool } from './feedback';

/**
 * A tool result with `isError: true`.
 */
export interface ToolErrorResult {
  isError: true;
  content: unknown[];
  [key: string]: unknown;
}

/**
 * Decides whether a failed tool call points the agent at the feedback tool.
 * `failure` is the error the tool threw, or the error result it returned.
 */
export type ErrorHintFilter = (toolName: string, failure: Error | ToolErrorResult) => boolean;

type ToolCallback = (...args: unknown[]) => unknown;

// Client errors per the MCP conventions; mirrors `isJsonRpcServerError` in `@sentry/core`'s MCP integration.
const JSON_RPC_CLIENT_ERROR_CODES = new Set([-32700, -32600, -32601, -32602, -32002]);

const originalMessages = new WeakMap<Error, string>();
const wrappedTools = new WeakSet<object>();
const hintCallbacks = new WeakSet<ToolCallback>();
let processorAdded = false;

/**
 * The default `errorHints` filter. Skips upstream HTTP 4xx and JSON-RPC client errors, which are not the server's to fix.
 *
 * @example
 * ```ts
 * addFeedbackTool(server, {
 *   errorHints: (toolName, failure) => shouldHintFeedback(failure) && !(failure instanceof CustomError),
 * });
 * ```
 */
export function shouldHintFeedback(failure: unknown): boolean {
  if (!isObjectLike(failure)) {
    return true;
  }

  const response = failure['response'];
  const status =
    failure['status'] ?? failure['statusCode'] ?? (isObjectLike(response) ? response['status'] : undefined);
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return false;
  }

  const code = failure['code'];

  return !(typeof code === 'number' && JSON_RPC_CLIENT_ERROR_CODES.has(code));
}

/**
 * Wraps every other tool on the server, registered before or after, so `feedbackHint` inside their calls uses this
 * feedback tool, and adds the feedback hint to their errors unless `errorHints` is `false`.
 * Thrown errors carry it in their message because MCP SDKs build the error result from the message alone;
 * an event processor restores the original message for Sentry. Does nothing without a server.
 */
export function addErrorHints(
  feedbackTool: RegisteredFeedbackTool,
  errorHints: boolean | ErrorHintFilter | undefined,
): void {
  const server = feedbackTool.server as Record<string, unknown> | undefined;
  if (!server) {
    return;
  }

  addRestoreMessageProcessor();

  const feedbackToolName = feedbackTool.name;
  const filterFailure: ErrorHintFilter =
    typeof errorHints === 'function' ? errorHints : (_toolName, failure) => shouldHintFeedback(failure);
  // Every hint ends with this, so a failure that already has one (written by the tool) gets no second one.
  const hintMarker = `with \`${feedbackToolName}\``;
  // Checked per failure, since on Cloudflare the client only exists inside a request, and the feedback tool can be
  // registered or disabled after this runs.
  const shouldHint: ErrorHintFilter = (toolName, failure) =>
    errorHints !== false &&
    isFeedbackAvailable() &&
    isFeedbackToolVisible(server, feedbackToolName) &&
    !mentions(failure, hintMarker) &&
    filterFailure(toolName, failure);
  const hint = formatFeedbackHint(feedbackToolName, feedbackTool.recipient);
  const wrap = (name: unknown, tool: unknown): void => {
    if (typeof name === 'string' && name !== feedbackToolName) {
      wrapRegisteredTool(name, tool, feedbackTool, hint, shouldHint);
    }
  };

  // Private in both MCP SDKs. `wrapMcpServerWithSentry` relies on the same map.
  const registeredTools = server['_registeredTools'];
  if (isObjectLike(registeredTools)) {
    for (const [name, tool] of Object.entries(registeredTools)) {
      wrap(name, tool);
    }
  }

  for (const method of ['registerTool', 'tool']) {
    if (typeof server[method] !== 'function') {
      continue;
    }

    fill(server, method, (original: ToolCallback) => {
      return function (this: unknown, name: unknown, ...rest: unknown[]): unknown {
        const registered = original.call(this, name, ...rest);
        const tools = server['_registeredTools'];
        wrap(name, registered ?? (isObjectLike(tools) && typeof name === 'string' ? tools[name] : undefined));

        return registered;
      };
    });
  }
}

// MCP SDK v2 calls a registered tool's `executor`, v1 calls its `handler` (`callback` before 1.24.0).
const TOOL_CALLBACK_KEYS = ['executor', 'handler', 'callback'] as const;

function wrapRegisteredTool(
  name: string,
  tool: unknown,
  feedbackTool: RegisteredFeedbackTool,
  hint: string,
  shouldHint: ErrorHintFilter,
): void {
  if (!isObjectLike(tool) || wrappedTools.has(tool)) {
    return;
  }

  if (!TOOL_CALLBACK_KEYS.some(candidate => typeof tool[candidate] === 'function')) {
    return;
  }

  wrappedTools.add(tool);
  let toolName = name;
  const wrapCallback = (): void => {
    const key = TOOL_CALLBACK_KEYS.find(candidate => typeof tool[candidate] === 'function');
    const original = key ? (tool[key] as ToolCallback) : undefined;
    if (!key || !original || hintCallbacks.has(original)) {
      return;
    }

    const wrapped = function (this: unknown, ...args: unknown[]): Promise<unknown> {
      return withFeedbackTool(feedbackTool, () =>
        callWithHint(() => original.apply(this, args), toolName, hint, shouldHint),
      );
    };
    hintCallbacks.add(wrapped);
    tool[key] = wrapped;
  };

  wrapCallback();

  // `update({ callback })` replaces the function we wrapped (v2 rebuilds `executor`), so wrap the new one.
  if (typeof tool['update'] === 'function') {
    fill(tool, 'update', (originalUpdate: ToolCallback) => {
      return function (this: unknown, updates: unknown, ...rest: unknown[]): unknown {
        const result = originalUpdate.call(this, updates, ...rest);
        if (isObjectLike(updates) && typeof updates['name'] === 'string') {
          toolName = updates['name'];
        }
        wrapCallback();

        return result;
      };
    });
  }
}

async function callWithHint(
  call: () => unknown,
  name: string,
  hint: string,
  shouldHint: ErrorHintFilter,
): Promise<unknown> {
  try {
    const result = await call();
    if (!isErrorResult(result) || !shouldHint(name, result)) {
      return result;
    }

    return { ...result, content: [...result.content, { type: 'text', text: hint }] };
  } catch (error) {
    throw addHintToError(error, name, hint, shouldHint);
  }
}

/**
 * Returns what a failed tool call rethrows. That is the thrown error with the hint in its message, or a new error
 * with the hint when the thrown value can't take one (a string, a plain object, a frozen error).
 * `wrapMcpServerWithSentry` captures the thrown value inside this wrapper, so only the client sees the new error.
 */
function addHintToError(thrown: unknown, name: string, hint: string, shouldHint: ErrorHintFilter): unknown {
  try {
    const failure = toError(thrown);
    if (!shouldHint(name, failure)) {
      return thrown;
    }

    const message = originalMessages.get(failure) ?? failure.message;
    const hinted = `${message}\n\n${hint}`;
    if (failure === thrown && setMessage(failure, hinted)) {
      originalMessages.set(failure, message);

      return failure;
    }

    return Object.assign(new Error(hinted), { cause: thrown });
  } catch {
    // A throwing `message` getter, `toString` or filter must not replace the tool's error.
    return thrown;
  }
}

/**
 * Turns a thrown non-Error into an Error for the `errorHints` filter, keeping fields like `status` and `code` it reads.
 */
function toError(thrown: unknown): Error {
  if (isError(thrown)) {
    return thrown;
  }

  return Object.assign(new Error(String(thrown)), isObjectLike(thrown) ? thrown : undefined, { cause: thrown });
}

/**
 * Sets `message` as an own property, since `DOMException` and some error subclasses only have a getter for it.
 * Returns false when the error can't take it, e.g. when it is frozen.
 */
function setMessage(error: Error, message: string): boolean {
  try {
    Object.defineProperty(error, 'message', { value: message, writable: true, configurable: true });

    return true;
  } catch {
    return false;
  }
}

function mentions(failure: Error | ToolErrorResult, text: string): boolean {
  if (isError(failure)) {
    return failure.message.includes(text);
  }

  return failure.content.some(
    block => isObjectLike(block) && typeof block['text'] === 'string' && block['text'].includes(text),
  );
}

function isErrorResult(result: unknown): result is ToolErrorResult {
  return isObjectLike(result) && result['isError'] === true && Array.isArray(result['content']);
}

function addRestoreMessageProcessor(): void {
  if (processorAdded) {
    return;
  }

  processorAdded = true;
  // The global scope applies to every client, including one created by a later `Sentry.init()`.
  getGlobalScope().addEventProcessor(restoreOriginalMessage);
}

function restoreOriginalMessage(event: Event, hint: EventHint): Event {
  const error = hint.originalException;
  const original = isError(error) ? originalMessages.get(error) : undefined;
  if (original === undefined) {
    return event;
  }

  for (const exception of event.exception?.values ?? []) {
    if (exception.value === (error as Error).message) {
      exception.value = original;
    }
  }

  return event;
}
