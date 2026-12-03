import { fill, isError, isObjectLike } from '@sentry/core';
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

const wrappedTools = new WeakSet<object>();
const hintCallbacks = new WeakSet<ToolCallback>();
const hintRequestHandlers = new WeakSet<ToolCallback>();
// What the tool callback did in a `tools/call` request, keyed by the request's abort signal. The SDK hands the callback
// the request context, but v2 copies it for multi-round calls, so the signal is the one object both sides share.
const callOutcomes = new WeakMap<object, { thrown: unknown } | { returned: true }>();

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
 * A thrown error is left untouched: the hint goes into the error result the MCP SDK builds from it, by wrapping the
 * SDK's `tools/call` request handler. Does nothing without a server.
 */
export function addErrorHints(
  feedbackTool: RegisteredFeedbackTool,
  errorHints: boolean | ErrorHintFilter | undefined,
): void {
  const server = feedbackTool.server as Record<string, unknown> | undefined;
  if (!server) {
    return;
  }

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
  wrapToolCallHandler(server, hint, shouldHint);

  for (const method of ['registerTool', 'tool']) {
    if (typeof server[method] !== 'function') {
      continue;
    }

    fill(server, method, (original: ToolCallback) => {
      return function (this: unknown, name: unknown, ...rest: unknown[]): unknown {
        const registered = original.call(this, name, ...rest);
        const tools = server['_registeredTools'];
        wrap(name, registered ?? (isObjectLike(tools) && typeof name === 'string' ? tools[name] : undefined));
        // The SDK sets its `tools/call` handler when the first tool is registered.
        wrapToolCallHandler(server, hint, shouldHint);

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
      // The SDK passes the request context last, after the arguments when the tool has an input schema.
      const signal = getRequestSignal(args[args.length - 1]);

      return withFeedbackTool(feedbackTool, () =>
        callWithHint(() => original.apply(this, args), toolName, hint, shouldHint, signal),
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
  signal: object | undefined,
): Promise<unknown> {
  try {
    const result = await call();
    if (signal && !isErrorResult(result)) {
      // The SDK can still reject it, against the tool's output schema.
      callOutcomes.set(signal, { returned: true });
    }
    if (!isErrorResult(result) || !shouldHint(name, result)) {
      return result;
    }

    return { ...result, content: [...result.content, { type: 'text', text: hint }] };
  } catch (error) {
    if (signal) {
      callOutcomes.set(signal, { thrown: error });
    }

    throw error;
  }
}

/**
 * Wraps the SDK's `tools/call` request handler, which turns a thrown tool error into an error result, so the hint is
 * appended to that result. Also hints when the callback succeeded but the SDK rejected its output, a server bug.
 */
function wrapToolCallHandler(server: Record<string, unknown>, hint: string, shouldHint: ErrorHintFilter): void {
  // Private in both MCP SDKs: the low-level server's request handlers by method.
  const protocol = server['server'];
  const handlers: unknown = isObjectLike(protocol) ? protocol['_requestHandlers'] : undefined;
  const handler: unknown = handlers instanceof Map ? handlers.get('tools/call') : undefined;
  if (!(handlers instanceof Map) || typeof handler !== 'function' || hintRequestHandlers.has(handler as ToolCallback)) {
    return;
  }

  const wrapped = async function (this: unknown, request: unknown, context: unknown): Promise<unknown> {
    const result = await (handler as ToolCallback).call(this, request, context);
    const signal = getRequestSignal(context);
    // Only calls whose callback ran: input validation and unknown tools are the client's to fix.
    const outcome = signal ? callOutcomes.get(signal) : undefined;
    const params = isObjectLike(request) ? request['params'] : undefined;
    const name = isObjectLike(params) ? params['name'] : undefined;
    if (!outcome || !isErrorResult(result) || typeof name !== 'string') {
      return result;
    }

    try {
      const failure = 'thrown' in outcome ? toError(outcome.thrown) : result;
      if (!shouldHint(name, failure)) {
        return result;
      }
    } catch {
      // A throwing `message` getter, `toString` or filter must not replace the tool's result.
      return result;
    }

    return { ...result, content: [...result.content, { type: 'text', text: hint }] };
  };
  hintRequestHandlers.add(wrapped);
  handlers.set('tools/call', wrapped);
}

/**
 * Returns the abort signal of the request a tool call belongs to: `extra.signal` in MCP SDK v1, `ctx.mcpReq.signal` in v2.
 */
function getRequestSignal(context: unknown): object | undefined {
  if (!isObjectLike(context)) {
    return undefined;
  }

  const mcpReq = context['mcpReq'];
  const signal = isObjectLike(mcpReq) ? mcpReq['signal'] : context['signal'];

  return isObjectLike(signal) ? signal : undefined;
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
