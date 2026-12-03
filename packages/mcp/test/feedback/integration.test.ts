import type { Client } from '@sentry/core';
import { getClient } from '@sentry/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTool } from '../../src/feedback/addFeedbackTool';
import type { FeedbackToolDefinition } from '../../src/feedback/createFeedbackTool';
import { mcpFeedbackIntegration } from '../../src/feedback/integration';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getClient: vi.fn() };
});

// Like an MCP SDK `McpServer`: `registerTool` stores the tool in `_registeredTools`, `server` holds the `serverInfo`.
function createServer(serverInfo: { name: string; title?: string } = { name: 'acme' }) {
  const _registeredTools: Record<string, object> = {};
  const registerTool = vi.fn(
    (name: string, _config: unknown, _handler: FeedbackToolDefinition['handler']) => (_registeredTools[name] = {}),
  );

  return { _registeredTools, registerTool, server: { _serverInfo: serverInfo } };
}

// Sets the integration up on the current client and returns what core's `wrapMcpServerWithSentry` does for each
// server it wraps.
function setUp(integration: ReturnType<typeof mcpFeedbackIntegration>): (server: object) => void {
  const listeners: Array<(server: object) => void> = [];
  const client = {
    getDsn: () => ({}),
    getDataCollectionOptions: () => ({ userInfo: true }),
    on: (hook: string, listener: (server: object) => void) => {
      if (hook === 'afterWrapMcpServer') {
        listeners.push(listener);
      }
    },
  } as unknown as Client;
  vi.mocked(getClient).mockReturnValue(client);
  integration.setup!(client);

  return server => listeners.forEach(listener => listener(server));
}

describe('mcpFeedbackIntegration', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('registers the feedback tool on every wrapped server', () => {
    const emitServerWrapped = setUp(mcpFeedbackIntegration({ serverName: 'Acme', name: 'report_friction' }));
    const servers = [createServer(), createServer()];
    // The error hints wrap `registerTool`, so keep the spies from before.
    const registerTools = servers.map(server => server.registerTool);

    servers.forEach(emitServerWrapped);

    for (const registerTool of registerTools) {
      expect(registerTool).toHaveBeenCalledWith(
        'report_friction',
        expect.objectContaining({ description: expect.stringContaining('the Acme server') }),
        expect.any(Function),
      );
    }
  });

  it.each([
    ['title', { name: 'acme', title: 'Acme MCP' }, 'the Acme MCP server'],
    ['name', { name: 'acme' }, 'the acme server'],
  ])("defaults serverName to the server's %s", (_, serverInfo, description) => {
    const server = createServer(serverInfo);
    const { registerTool } = server;

    setUp(mcpFeedbackIntegration())(server);

    expect(registerTool).toHaveBeenCalledWith(
      'submit_feedback',
      expect.objectContaining({ description: expect.stringContaining(description) }),
      expect.any(Function),
    );
  });

  it('skips a server that is not an MCP SDK McpServer', () => {
    const registerTool = vi.fn();

    setUp(mcpFeedbackIntegration())({ registerTool });

    expect(registerTool).not.toHaveBeenCalled();
  });

  it('registers the tool once when addFeedbackTool is also used on the server', () => {
    const emitServerWrapped = setUp(mcpFeedbackIntegration());
    const addedFirst = createServer();
    const addedAfter = createServer();
    const registerTools = [addedFirst.registerTool, addedAfter.registerTool];

    addFeedbackTool(addedFirst);
    emitServerWrapped(addedFirst);
    emitServerWrapped(addedAfter);
    addFeedbackTool(addedAfter);

    expect(registerTools[0]).toHaveBeenCalledTimes(1);
    expect(registerTools[1]).toHaveBeenCalledTimes(1);
  });

  it('warns and adds nothing when @sentry/mcp sees another client than the SDK, as with a second @sentry/core', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const on = vi.fn();
    vi.mocked(getClient).mockReturnValue(undefined);

    mcpFeedbackIntegration().setup!({ on } as unknown as Client);

    expect(on).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('different version than your Sentry SDK'));
    warn.mockRestore();
  });
});
