import type { Event, EventProcessor } from '@sentry/core';
import { getClient, getGlobalScope } from '@sentry/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTool } from '../src/addFeedbackTool';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getClient: vi.fn() };
});

const HINT = "If this keeps failing, report it to this server's maintainers with `submit_feedback`.";

type Callback = (...args: unknown[]) => unknown;

// Mirrors where each MCP SDK keeps a registered tool's callback: `executor` in v2, `handler` in v1.
function createServer(callbackKey: 'executor' | 'handler') {
  const _registeredTools: Record<string, Record<string, Callback>> = {};
  const server = {
    _registeredTools,
    registerTool(name: string, _config: unknown, callback: Callback) {
      _registeredTools[name] = { [callbackKey]: callback };
      return _registeredTools[name];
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

describe.each(['executor', 'handler'] as const)('error hints (tool %s)', callbackKey => {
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

  it('skips failures the errorHints filter rejects', async () => {
    const server = createServer(callbackKey);
    class ValidationError extends Error {}
    const error = new ValidationError('query is required');
    addFeedbackTool(server, { errorHints: (_name, failure) => !(failure instanceof ValidationError) });
    server.registerTool('validates', {}, () => {
      throw error;
    });

    await expect(server.call('validates')).rejects.toBe(error);
    expect(error.message).toBe('query is required');
  });

  it('does not wrap tools when errorHints is false', async () => {
    const server = createServer(callbackKey);
    addFeedbackTool(server, { errorHints: false });
    server.registerTool('failed', {}, () => ({ isError: true, content: [{ type: 'text', text: 'nope' }] }));

    await expect(server.call('failed')).resolves.toEqual({ isError: true, content: [{ type: 'text', text: 'nope' }] });
  });
});
