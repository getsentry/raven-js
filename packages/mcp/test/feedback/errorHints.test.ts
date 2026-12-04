import { getClient, withScope } from '@sentry/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTool } from '../../src/feedback/addFeedbackTool';
import type { ToolErrorResult } from '../../src/feedback/errorHints';
import { shouldHintFeedback } from '../../src/feedback/errorHints';
import { feedbackHint, withFeedbackHint } from '../../src/feedback/captureFeedback';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getClient: vi.fn() };
});

const HINT =
  "If this keeps failing after you adjust your request, report it to this server's team with `submit_feedback`.";

type Callback = (...args: unknown[]) => unknown;

type CallbackKey = 'executor' | 'handler' | 'callback';

// Keeps the callback where each MCP SDK does: `executor` in v2, `handler` in v1, `callback` in v1 before 1.24.0.
// Mimics the SDK's `tools/call`: thrown errors become results, plus v2's text for non-object `structuredContent`.
function createServer(callbackKey: CallbackKey) {
  const _registeredTools: Record<string, Record<string, unknown>> = {};
  const _requestHandlers = new Map<string, Callback>();
  const toolCallHandler = async (request: unknown, context: unknown): Promise<unknown> => {
    const { name, arguments: args } = (request as { params: { name: string; arguments?: Record<string, unknown> } })
      .params;
    const tool = _registeredTools[name]!;
    try {
      if (tool.requiredInput && !args?.[tool.requiredInput as string]) {
        throw new Error(`Input validation error: Invalid arguments for tool ${name}`);
      }
      const result = await (tool[callbackKey] as Callback)(args, context);
      const { content, structuredContent } = result as {
        content: Array<{ type: string }>;
        structuredContent?: unknown;
      };
      if (tool.requiresStructuredContent && !structuredContent) {
        throw new Error(`Output validation error: Tool ${name} has an output schema but no structured content`);
      }
      if (Array.isArray(structuredContent) && !content.some(block => block.type === 'text')) {
        return {
          ...(result as object),
          content: [...content, { type: 'text', text: JSON.stringify(structuredContent) }],
        };
      }

      return result;
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
      };
    }
  };
  const server = {
    _registeredTools,
    server: { _requestHandlers },
    registerTool(
      name: string,
      config: { requiredInput?: string; requiresStructuredContent?: boolean },
      callback: Callback,
    ) {
      const tool: Record<string, unknown> = {
        ...config,
        [callbackKey]: callback,
        // Like the SDKs, `update({ callback })` puts the new function under the same key
        update: (updates: unknown) => {
          const { callback: next } = updates as { callback?: Callback };
          if (next) {
            tool[callbackKey] = next;
          }
        },
      };
      _registeredTools[name] = tool;
      if (!_requestHandlers.has('tools/call')) {
        _requestHandlers.set('tools/call', toolCallHandler);
      }
      return tool as { update: Callback };
    },
    call(name: string, args?: Record<string, unknown>) {
      const signal = new AbortController().signal;
      // v1 passes `extra` with the signal, v2 passes `ctx` with it under `mcpReq`
      const context = callbackKey === 'executor' ? { mcpReq: { signal } } : { signal };

      return Promise.resolve(_requestHandlers.get('tools/call')!({ params: { name, arguments: args } }, context));
    },
  };

  return server;
}

function errorResult(...texts: string[]) {
  return { isError: true, content: texts.map(text => ({ type: 'text', text })) };
}

describe.each(['executor', 'handler', 'callback'] as const)('error hints (tool %s)', callbackKey => {
  beforeEach(() => {
    vi.mocked(getClient).mockReturnValue({
      getDsn: () => ({}),
      getDataCollectionOptions: () => ({ userInfo: true }),
    } as unknown as ReturnType<typeof getClient>);
  });

  it('appends the hint to error results of tools registered before and after', async () => {
    const server = createServer(callbackKey);
    const failed = () => ({ isError: true, content: [{ type: 'text', text: 'Upstream returned 500.' }] });
    server.registerTool('before', {}, failed);

    addFeedbackTool(server);
    server.registerTool('after', {}, failed);

    for (const name of ['before', 'after']) {
      await expect(server.call(name)).resolves.toEqual({
        isError: true,
        content: [
          { type: 'text', text: 'Upstream returned 500.' },
          { type: 'text', text: HINT },
        ],
      });
    }
  });

  it('names the server and tool name given to addFeedbackTool', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server, { name: 'submit_feedback_to_acme_team', serverName: 'Acme' });
    server.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));

    await expect(server.call('failed')).resolves.toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'nope' },
        {
          type: 'text',
          text: 'If this keeps failing after you adjust your request, report it to the Acme team with `submit_feedback_to_acme_team`.',
        },
      ],
    });
  });

  it('leaves successful results alone', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    server.registerTool('ok', {}, () => ({ content: [{ type: 'text', text: 'done' }] }));

    await expect(server.call('ok')).resolves.toEqual({ content: [{ type: 'text', text: 'done' }] });
  });

  it('adds the hint to the error result built from a thrown error and leaves the error alone', async () => {
    const server = createServer(callbackKey);
    const error = new Error('Upstream returned 500');
    addFeedbackTool(server);
    server.registerTool('throws', {}, () => {
      throw error;
    });

    await expect(server.call('throws')).resolves.toEqual(errorResult('Upstream returned 500', HINT));
    expect(error.message).toBe('Upstream returned 500');
  });

  it.each([
    ['an aborted fetch', new DOMException('This operation was aborted', 'AbortError'), 'This operation was aborted'],
    ['a frozen error', Object.freeze(new Error('Upstream returned 500')), 'Upstream returned 500'],
    ['a string', 'boom', 'boom'],
  ])('adds the hint when the tool throws %s', async (_label, thrown, message) => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    server.registerTool('throws', {}, () => {
      throw thrown;
    });

    await expect(server.call('throws')).resolves.toEqual(errorResult(message, HINT));
  });

  it('adds the hint after the text the SDK writes for structuredContent', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    server.registerTool('quota', {}, () => ({
      isError: true,
      content: [],
      structuredContent: ['quota exceeded', 'retry in 60s'],
    }));

    await expect(server.call('quota')).resolves.toMatchObject(errorResult('["quota exceeded","retry in 60s"]', HINT));
  });

  it('reads the status of thrown non-Error objects', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    server.registerTool('not-found', {}, () => {
      throw { status: 404, message: 'Not found' };
    });

    await expect(server.call('not-found')).resolves.toEqual(errorResult('[object Object]'));
  });

  it('adds the hint when the SDK rejects the output of a tool, but not its input', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    server.registerTool('bad-output', { requiresStructuredContent: true }, () => ({ content: [] }));
    server.registerTool('needs-input', { requiredInput: 'query' }, () => ({ content: [] }));

    await expect(server.call('bad-output')).resolves.toEqual(
      errorResult('Output validation error: Tool bad-output has an output schema but no structured content', HINT),
    );
    await expect(server.call('needs-input')).resolves.toEqual(
      errorResult('Input validation error: Invalid arguments for tool needs-input'),
    );
  });

  it('adds the hint to thrown errors of tools registered before addFeedbackTool', async () => {
    const server = createServer(callbackKey);
    server.registerTool('throws', {}, () => {
      throw new Error('Upstream returned 500');
    });
    addFeedbackTool(server);

    await expect(server.call('throws')).resolves.toEqual(errorResult('Upstream returned 500', HINT));
  });

  it('leaves the error result alone when the errorHints filter throws', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server, {
      errorHints: () => {
        throw new Error('filter broke');
      },
    });
    server.registerTool('throws', {}, () => {
      throw new Error('Upstream returned 500');
    });

    await expect(server.call('throws')).resolves.toEqual(errorResult('Upstream returned 500'));
  });

  it('does not add the hint to the feedback tool itself', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);

    const result = await server.call('submit_feedback', {
      task: 'x',
      kind: 'idea',
      impact: 'friction',
      description: 'N/A',
    });
    expect(result).toEqual({ isError: true, content: [{ type: 'text', text: expect.not.stringContaining(HINT) }] });
  });

  it('skips upstream 4xx errors by default but hints on 5xx', async () => {
    const server = createServer(callbackKey);
    const rateLimited = Object.assign(new Error('Too many requests'), { status: 429 });
    const upstreamDown = Object.assign(new Error('Bad gateway'), { status: 502 });
    addFeedbackTool(server);
    server.registerTool('rate-limited', {}, () => {
      throw rateLimited;
    });
    server.registerTool('upstream-down', {}, () => {
      throw upstreamDown;
    });

    await expect(server.call('rate-limited')).resolves.toEqual(errorResult('Too many requests'));
    await expect(server.call('upstream-down')).resolves.toEqual(errorResult('Bad gateway', HINT));
  });

  it('skips failures the errorHints filter rejects', async () => {
    const server = createServer(callbackKey);
    class CustomError extends Error {}
    const error = new CustomError('query is required');
    addFeedbackTool(server, { errorHints: (_name, failure) => !(failure instanceof CustomError) });
    server.registerTool('custom', {}, () => {
      throw error;
    });

    await expect(server.call('custom')).resolves.toEqual(errorResult('query is required'));
  });

  it('passes thrown errors and error results to the errorHints filter', async () => {
    const server = createServer(callbackKey);
    const failures: Array<Error | ToolErrorResult> = [];
    const thrown = new Error('Upstream returned 500');
    const returned = { isError: true, content: [{ type: 'text', text: 'nope' }] };
    addFeedbackTool(server, {
      errorHints: (_name, failure) => {
        failures.push(failure);

        // Narrows without casts: an Error, or a result with `content`
        return failure instanceof Error || failure.content.length > 0;
      },
    });
    server.registerTool('throws', {}, () => {
      throw thrown;
    });
    server.registerTool('returns', {}, () => returned);

    await server.call('throws');
    await server.call('returns');

    expect(failures).toEqual([thrown, returned]);
  });

  it('names its own server and tool, not the ones from the last addFeedbackTool call', async () => {
    const orders = createServer(callbackKey);
    addFeedbackTool(orders, { name: 'submit_feedback_to_orders', serverName: 'Orders' });
    orders.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));
    addFeedbackTool(createServer(callbackKey), { serverName: 'Billing' });

    await expect(orders.call('failed')).resolves.toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'nope' },
        {
          type: 'text',
          text: 'If this keeps failing after you adjust your request, report it to the Orders team with `submit_feedback_to_orders`.',
        },
      ],
    });
  });

  it.each([true, false])(
    'makes feedbackHint inside a tool call name its own server (errorHints: %s)',
    async errorHints => {
      const orders = createServer(callbackKey);
      const billing = createServer(callbackKey);
      addFeedbackTool(orders, { name: 'submit_feedback_to_orders', serverName: 'Orders', errorHints });
      addFeedbackTool(billing, { serverName: 'Billing', errorHints });
      const hintAfterAwait = async () => {
        await Promise.resolve();

        // The handler forking the scope, like `startSpan` does, keeps the server's tool
        return withScope(() => withFeedbackHint({ content: [] }));
      };
      orders.registerTool('search', {}, hintAfterAwait);
      billing.registerTool('search', {}, hintAfterAwait);

      await expect(orders.call('search')).resolves.toEqual({
        content: [
          {
            type: 'text',
            text: 'If this keeps failing after you adjust your request, report it to the Orders team with `submit_feedback_to_orders`.',
          },
        ],
      });
      await expect(billing.call('search')).resolves.toEqual({
        content: [
          {
            type: 'text',
            text: 'If this keeps failing after you adjust your request, report it to the Billing team with `submit_feedback`.',
          },
        ],
      });
      // Outside a tool call the last addFeedbackTool call wins
      expect(feedbackHint()).toContain('the Billing team');
    },
  );

  it('skips the hint while Sentry has no client and adds it once it has one', async () => {
    const client = getClient();
    vi.mocked(getClient).mockReturnValue(undefined);
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    server.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));

    await expect(server.call('failed')).resolves.toEqual({ isError: true, content: [{ type: 'text', text: 'nope' }] });

    vi.mocked(getClient).mockReturnValue(client);

    await expect(server.call('failed')).resolves.toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'nope' },
        { type: 'text', text: HINT },
      ],
    });
  });

  it('keeps the hint after the tool callback is updated', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    const tool = server.registerTool('failed', {}, () => ({
      isError: true,
      content: [{ type: 'text', text: 'first' }],
    }));
    tool.update!({ callback: () => ({ isError: true, content: [{ type: 'text', text: 'second' }] }) });
    tool.update!({ enabled: false });

    await expect(server.call('failed')).resolves.toEqual({
      isError: true,
      content: [
        { type: 'text', text: 'second' },
        { type: 'text', text: HINT },
      ],
    });
  });

  it('does not add a second hint to failures that already have one', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server);
    const ownHint = withFeedbackHint(
      { isError: true, content: [{ type: 'text', text: 'Index is rebuilding.' }] },
      'If this keeps failing after the rebuild',
    );
    const error = new Error(`Upstream returned 500. ${feedbackHint('If retrying does not help')}`);
    server.registerTool('hinted-result', {}, () => ownHint);
    server.registerTool('hinted-throw', {}, () => {
      throw error;
    });

    await expect(server.call('hinted-result')).resolves.toEqual(ownHint);
    await expect(server.call('hinted-throw')).resolves.toEqual(errorResult(error.message));
  });

  it('never modifies successful results, structured or not', async () => {
    const server = createServer(callbackKey);
    const structured = { content: [{ type: 'text', text: '{"orders":[]}' }], structuredContent: { orders: [] } };
    addFeedbackTool(server);
    server.registerTool('structured', {}, () => structured);

    await expect(server.call('structured')).resolves.toBe(structured);
  });

  it('does not wrap tools when errorHints is false', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server, { errorHints: false });
    server.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));

    await expect(server.call('failed')).resolves.toEqual({ isError: true, content: [{ type: 'text', text: 'nope' }] });
  });
});

describe('shouldHintFeedback', () => {
  it.each([
    ['axios-style response status', { response: { status: 403 } }],
    ['got-style statusCode', { statusCode: 404 }],
    ['SDK-style status', Object.assign(new Error('Rate limited'), { status: 429 })],
    ['JSON-RPC InvalidParams', Object.assign(new Error('Invalid params'), { code: -32602 })],
    ['JSON-RPC MethodNotFound', Object.assign(new Error('Method not found'), { code: -32601 })],
    ['MCP ResourceNotFound', Object.assign(new Error('Resource not found'), { code: -32002 })],
  ])('skips %s', (_label, failure) => {
    expect(shouldHintFeedback(failure)).toBe(false);
  });

  it.each([
    ['5xx status', Object.assign(new Error('Bad gateway'), { status: 502 })],
    ['JSON-RPC InternalError', Object.assign(new Error('Internal error'), { code: -32603 })],
    ['server-defined JSON-RPC error', Object.assign(new Error('Server error'), { code: -32020 })],
    ['plain error', new Error('Cannot read properties of undefined')],
    ['Node system error code', Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })],
    ['error result', { isError: true, content: [{ type: 'text', text: 'Upstream returned 500.' }] }],
    ['thrown string', 'boom'],
  ])('hints on %s', (_label, failure) => {
    expect(shouldHintFeedback(failure)).toBe(true);
  });
});
