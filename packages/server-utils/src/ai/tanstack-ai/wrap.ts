import type { Span } from '@sentry/core';
import { withActiveSpan } from '@sentry/core';
import type { TanstackAITool } from './types';

// The tools that we wrapped, so that `onConfig` does not wrap them again.
const wrappedTools = new WeakSet<TanstackAITool>();

/**
 * Makes the `execute_tool` span of a tool call active while the tool runs. TanStack looks the tools up
 * by name, and it gives the tool run a context with the ID of the tool call.
 */
export function wrapTool(tool: TanstackAITool, getToolSpan: (toolCallId: string) => Span | undefined): TanstackAITool {
  const execute = tool.execute;
  if (typeof execute !== 'function' || wrappedTools.has(tool)) {
    return tool;
  }
  const wrapped: TanstackAITool = {
    ...tool,
    execute(args: unknown, context?: { toolCallId?: string }) {
      const span = context?.toolCallId ? getToolSpan(context.toolCallId) : undefined;
      const run = (): unknown => execute.call(tool, args, context);
      return span ? withActiveSpan(span, run) : run();
    },
  };
  wrappedTools.add(wrapped);
  return wrapped;
}

/**
 * Makes the `chat` span of the current model call active while the adapter talks to the provider.
 * `chatStream` does its work when the stream is read, so each read runs with the span active.
 */
export function wrapAdapter(adapter: object, getChatSpan: () => Span | undefined): object {
  return new Proxy(adapter, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop);
      if (typeof value !== 'function') {
        return value;
      }
      if (prop === 'chatStream') {
        return (...args: unknown[]) => {
          const span = getChatSpan();
          const stream = value.apply(target, args) as AsyncIterable<unknown>;
          return span ? bindAsyncIterable(stream, span) : stream;
        };
      }
      if (prop === 'structuredOutput') {
        return (...args: unknown[]) => {
          const span = getChatSpan();
          return span ? withActiveSpan(span, () => value.apply(target, args)) : value.apply(target, args);
        };
      }
      // Adapters are class instances, and their methods can use private fields.
      return value.bind(target);
    },
  });
}

function bindAsyncIterable<T>(iterable: AsyncIterable<T>, span: Span): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      const iterator = withActiveSpan(span, () => iterable[Symbol.asyncIterator]());
      return {
        next: () => withActiveSpan(span, () => iterator.next()),
        // `chat()` stops reading the stream early, for example on an abort.
        return: (value?: unknown) =>
          withActiveSpan(
            span,
            () => iterator.return?.(value) ?? Promise.resolve({ done: true as const, value: undefined }),
          ),
      };
    },
  };
}
