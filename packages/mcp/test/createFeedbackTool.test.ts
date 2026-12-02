import { captureFeedback, getActiveSpan, getClient, SentrySpan } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFeedbackTool } from '../src/createFeedbackTool';
import { feedbackHint, feedbackInputSchema, feedbackOutputSchema, withFeedbackHint } from '../src/feedback';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getActiveSpan: vi.fn(), getClient: vi.fn() };
});

const report = {
  task: 'find slow endpoints',
  kind: 'missing',
  impact: 'blocked',
  description: 'No p95 tool.',
} as const;

describe('createFeedbackTool', () => {
  beforeEach(() => {
    vi.mocked(getClient).mockReturnValue({
      getDsn: () => ({}),
      getDataCollectionOptions: () => ({ userInfo: true }),
    } as unknown as ReturnType<typeof getClient>);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('returns a tool definition that sends reports', () => {
    const server = { server: { getClientVersion: () => ({ name: 'cursor' }) } };

    const tool = createFeedbackTool({ serverName: 'Orders', server });

    expect(tool.name).toBe('submit_feedback');
    expect(tool.config).toEqual({
      title: 'Submit Feedback',
      description: expect.stringContaining('the Orders MCP server'),
      inputSchema: feedbackInputSchema,
      outputSchema: feedbackOutputSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    });
    expect(tool.handler(report)).toEqual({
      content: [{ type: 'text', text: 'Feedback sent (ID event-id).' }],
      structuredContent: { feedbackId: 'event-id' },
    });
    expect(captureFeedback).toHaveBeenCalledWith(expect.objectContaining({ name: 'MCP agent (cursor)' }));
  });

  it('names the agent from the v2 handler context, then the server, then the active span', () => {
    const server = { server: { getClientVersion: () => ({ name: 'cursor' }) } };
    const context = { mcpReq: { envelope: { 'io.modelcontextprotocol/clientInfo': { name: 'claude-code' } } } };
    vi.mocked(getActiveSpan).mockReturnValue(new SentrySpan({ attributes: { 'mcp.client.name': 'windsurf' } }));

    createFeedbackTool({ server }).handler(report, context);
    createFeedbackTool({ server }).handler(report, {});
    createFeedbackTool().handler(report, {});
    vi.mocked(getActiveSpan).mockReturnValue(undefined);
    createFeedbackTool().handler(report);

    ['MCP agent (claude-code)', 'MCP agent (cursor)', 'MCP agent (windsurf)', 'MCP agent'].forEach((name, index) => {
      expect(captureFeedback).toHaveBeenNthCalledWith(index + 1, expect.objectContaining({ name }));
    });
  });

  it('makes its name and serverName the defaults for the hints', () => {
    createFeedbackTool({ name: 'submit_feedback_to_orders', serverName: 'Orders' });
    const hint = 'If retrying does not help, report it to the Orders team with `submit_feedback_to_orders`.';

    expect(feedbackHint('If retrying does not help')).toBe(hint);
    expect(withFeedbackHint({ content: [] }, 'If retrying does not help')).toEqual({
      content: [{ type: 'text', text: hint }],
    });
  });

  it.each([
    [undefined, true],
    [false, false],
  ])(
    "adds error hints to the server's other tools when given the server (errorHints: %s)",
    async (errorHints, hinted) => {
      type Handler = (...args: never[]) => unknown;
      const tools: Record<string, { handler: Handler }> = {};
      const server = {
        _registeredTools: tools,
        registerTool: (name: string, _config: unknown, handler: Handler) => (tools[name] = { handler }),
      };
      const failed = { isError: true, content: [{ type: 'text', text: 'Upstream returned 500.' }] };

      const tool = createFeedbackTool({ serverName: 'Orders', server, errorHints });
      server.registerTool(tool.name, tool.config, tool.handler);
      server.registerTool('search', {}, () => failed);

      const content = hinted
        ? [
            ...failed.content,
            {
              type: 'text',
              text: 'If this keeps failing after you adjust your request, report it to the Orders team with `submit_feedback`.',
            },
          ]
        : failed.content;
      expect(await tools['search']!.handler()).toEqual({ ...failed, content });
    },
  );

  it('adds no hints while the tool is not registered or is disabled on the server', async () => {
    type Handler = (...args: never[]) => unknown;
    const tools: Record<string, { handler: Handler; enabled?: boolean }> = {};
    const server = {
      _registeredTools: tools,
      registerTool: (name: string, _config: unknown, handler: Handler) => (tools[name] = { handler }),
    };
    const failed = { isError: true, content: [{ type: 'text', text: 'Upstream returned 500.' }] };
    const hint =
      "If this keeps failing after you adjust your request, report it to this server's team with `submit_feedback`.";

    const tool = createFeedbackTool({ server });
    server.registerTool('search', {}, () => failed);

    expect(await tools['search']!.handler()).toEqual(failed);
    expect(feedbackHint()).toBe('');
    expect(withFeedbackHint({ content: [] })).toEqual({ content: [] });

    server.registerTool(tool.name, tool.config, tool.handler);

    expect(await tools['search']!.handler()).toEqual({
      ...failed,
      content: [...failed.content, { type: 'text', text: hint }],
    });
    expect(feedbackHint()).toBe(hint);

    tools[tool.name]!.enabled = false;

    expect(await tools['search']!.handler()).toEqual(failed);
    expect(feedbackHint()).toBe('');
    expect(withFeedbackHint({ content: [] })).toEqual({ content: [] });
  });

  it('returns an error while Sentry has no client', () => {
    vi.mocked(getClient).mockReturnValue(undefined);

    expect(createFeedbackTool().handler(report)).toEqual({
      isError: true,
      content: [{ type: 'text', text: "Feedback isn't available on this server." }],
    });
    expect(captureFeedback).not.toHaveBeenCalled();
  });
});
