import type { Event, EventProcessor } from '@sentry/core';
import { getClient, getGlobalScope, withScope } from '@sentry/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTool } from '../src/addFeedbackTool';
import type { ToolErrorResult } from '../src/errorHints';
import { shouldHintFeedback } from '../src/errorHints';
import { feedbackHint, withFeedbackHint } from '../src/feedback';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getClient: vi.fn() };
});

const HINT =
  "If this keeps failing after you adjust your request, report it to this server's team with `submit_feedback`.";

type Callback = (...args: unknown[]) => unknown;

// Mirrors where each MCP SDK keeps a registered tool's callback: `executor` in v2, `handler` in v1, and `callback` in
// v1 before 1.24.0.
function createServer(callbackKey: 'executor' | 'handler' | 'callback') {
  const _registeredTools: Record<string, Record<string, Callback>> = {};
  const server = {
    _registeredTools,
    registerTool(name: string, _config: unknown, callback: Callback) {
      const tool: Record<string, Callback> = {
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
      return tool;
    },
    call(name: string, ...args: unknown[]) {
      return Promise.resolve(_registeredTools[name]![callbackKey]!(...args));
    },
  };

  return server;
}

function runEventProcessors(event: Event, originalException: unknown): Event {
  const { eventProcessors } = getGlobalScope().getScopeData();

  return eventProcessors.reduce<Event>(
    (current, processor: EventProcessor) => processor(current, { originalException }) as Event,
    event,
  );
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

  it('adds the hint to thrown errors and restores the original message on the Sentry event', async () => {
    const server = createServer(callbackKey);
    const error = new Error('Upstream returned 500');
    addFeedbackTool(server);
    server.registerTool('throws', {}, () => {
      throw error;
    });

    await expect(server.call('throws')).rejects.toBe(error);
    expect(error.message).toBe(`Upstream returned 500\n\n${HINT}`);

    const event = runEventProcessors({ exception: { values: [{ type: 'Error', value: error.message }] } }, error);
    expect(event.exception?.values?.[0]?.value).toBe('Upstream returned 500');
  });

  it('adds the hint to errors whose message has only a getter, like an aborted fetch', async () => {
    const server = createServer(callbackKey);
    const error = new DOMException('This operation was aborted', 'AbortError');
    addFeedbackTool(server);
    server.registerTool('aborted', {}, () => {
      throw error;
    });

    await expect(server.call('aborted')).rejects.toBe(error);
    expect(error.message).toBe(`This operation was aborted\n\n${HINT}`);

    const event = runEventProcessors({ exception: { values: [{ type: 'Error', value: error.message }] } }, error);
    expect(event.exception?.values?.[0]?.value).toBe('This operation was aborted');
  });

  it('throws a new error with the hint when the thrown value cannot take one', async () => {
    const server = createServer(callbackKey);
    const frozen = Object.freeze(new Error('Upstream returned 500'));
    addFeedbackTool(server);
    server.registerTool('frozen', {}, () => {
      throw frozen;
    });
    server.registerTool('string', {}, () => {
      throw 'boom';
    });

    await expect(server.call('frozen')).rejects.toMatchObject({
      message: `Upstream returned 500\n\n${HINT}`,
      cause: frozen,
    });
    await expect(server.call('string')).rejects.toMatchObject({ message: `boom\n\n${HINT}`, cause: 'boom' });
    expect(frozen.message).toBe('Upstream returned 500');
  });

  it('reads the status of thrown non-Error objects', async () => {
    const server = createServer(callbackKey);
    const notFound = { status: 404, message: 'Not found' };
    addFeedbackTool(server);
    server.registerTool('not-found', {}, () => {
      throw notFound;
    });

    await expect(server.call('not-found')).rejects.toBe(notFound);
  });

  it('rethrows the original error when reading its message throws', async () => {
    const server = createServer(callbackKey);
    const error = new Error('Upstream returned 500');
    Object.defineProperty(error, 'message', {
      get() {
        throw new Error('no message');
      },
    });
    addFeedbackTool(server);
    server.registerTool('broken', {}, () => {
      throw error;
    });

    await expect(server.call('broken')).rejects.toBe(error);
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

    await expect(server.call('rate-limited')).rejects.toBe(rateLimited);
    await expect(server.call('upstream-down')).rejects.toBe(upstreamDown);
    expect(rateLimited.message).toBe('Too many requests');
    expect(upstreamDown.message).toBe(`Bad gateway\n\n${HINT}`);
  });

  it('skips failures the errorHints filter rejects', async () => {
    const server = createServer(callbackKey);
    class CustomError extends Error {}
    const error = new CustomError('query is required');
    addFeedbackTool(server, { errorHints: (_name, failure) => !(failure instanceof CustomError) });
    server.registerTool('custom', {}, () => {
      throw error;
    });

    await expect(server.call('custom')).rejects.toBe(error);
    expect(error.message).toBe('query is required');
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

    await expect(server.call('throws')).rejects.toBe(thrown);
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
    await expect(server.call('hinted-throw')).rejects.toBe(error);
    expect(error.message).toBe(
      "Upstream returned 500. If retrying does not help, report it to this server's team with `submit_feedback`.",
    );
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
