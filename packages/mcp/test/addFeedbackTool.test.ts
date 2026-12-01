import { captureFeedback, getClient } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTool } from '../src/addFeedbackTool';
import { feedbackHint, feedbackInputSchema, withFeedbackHint } from '../src/feedback';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getClient: vi.fn() };
});

const report = {
  task: 'find slow endpoints',
  kind: 'missing',
  impact: 'blocked',
  description: 'No p95 tool.',
} as const;

describe('addFeedbackTool', () => {
  beforeEach(() => {
    vi.mocked(getClient).mockReturnValue({
      getDsn: () => ({}),
      getDataCollectionOptions: () => ({ userInfo: true }),
    } as unknown as ReturnType<typeof getClient>);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('registers the tool with registerTool and sends reports', () => {
    const registerTool = vi.fn();
    const server = { registerTool, server: { getClientVersion: () => ({ name: 'cursor' }) } };

    addFeedbackTool(server, { serverName: 'Acme' });

    expect(registerTool).toHaveBeenCalledWith(
      'submit_feedback',
      expect.objectContaining({
        description: expect.stringContaining('the Acme MCP server'),
        inputSchema: feedbackInputSchema,
      }),
      expect.any(Function),
    );

    const handler = registerTool.mock.lastCall![2];
    expect(handler(report)).toEqual({ content: [{ type: 'text', text: 'Feedback sent (ID event-id).' }] });
    expect(captureFeedback).toHaveBeenCalledWith(expect.objectContaining({ name: 'MCP agent (cursor)' }));
  });

  it('withFeedbackHint uses the tool from the last addFeedbackTool call', () => {
    addFeedbackTool({ registerTool: vi.fn() }, { serverName: 'Acme' });
    addFeedbackTool({ registerTool: vi.fn() }, { name: 'submit_feedback_to_orders', serverName: 'Orders' });
    const result = { content: [{ type: 'text', text: '[]' }], structuredContent: { orders: [] } };

    expect(withFeedbackHint(result, 'If this stays empty after you broaden the query')).toEqual({
      content: [
        { type: 'text', text: '[]' },
        {
          type: 'text',
          text: 'If this stays empty after you broaden the query, report it to the Orders maintainers with `submit_feedback_to_orders`.',
        },
      ],
      structuredContent: { orders: [] },
    });
  });

  it('withFeedbackHint returns the result unchanged before a tool is registered or while Sentry has no client', async () => {
    const result = { content: [{ type: 'text', text: '[]' }] };
    vi.resetModules();
    const fresh = { ...(await import('../src/addFeedbackTool')), ...(await import('../src/feedback')) };

    expect(fresh.withFeedbackHint(result)).toBe(result);

    fresh.addFeedbackTool({});
    expect(fresh.withFeedbackHint(result)).toBe(result);

    fresh.addFeedbackTool({ registerTool: vi.fn() });
    vi.mocked(getClient).mockReturnValue(undefined);
    expect(fresh.withFeedbackHint(result)).toBe(result);
  });

  it('feedbackHint defaults to the tool from the last addFeedbackTool call', () => {
    addFeedbackTool({ registerTool: vi.fn() }, { name: 'submit_feedback_to_orders', serverName: 'Orders' });

    expect(feedbackHint({ condition: 'If retrying does not help' })).toBe(
      'If retrying does not help, report it to the Orders maintainers with `submit_feedback_to_orders`.',
    );
    expect(feedbackHint({ toolName: 'report_issue', recipient: 'the Sentry MCP team' })).toBe(
      'If this keeps failing after you adjust your request, report it to the Sentry MCP team with `report_issue`.',
    );
  });

  it('falls back to the legacy tool() method', () => {
    const tool = vi.fn();

    addFeedbackTool({ tool }, { name: 'submit_feedback_to_acme_team', description: 'Custom.' });

    expect(tool).toHaveBeenCalledWith(
      'submit_feedback_to_acme_team',
      'Custom.',
      feedbackInputSchema,
      expect.any(Function),
    );
  });

  it('returns a tool error for filler reports', () => {
    const registerTool = vi.fn();
    addFeedbackTool({ registerTool });

    const handler = registerTool.mock.lastCall![2];
    expect(handler({ ...report, description: 'N/A' })).toEqual({
      isError: true,
      content: [{ type: 'text', text: expect.stringContaining('`description` is a placeholder') }],
    });
    expect(captureFeedback).not.toHaveBeenCalled();
  });

  // On Cloudflare the client only exists inside a request, so the tool can be added before it.
  it('registers the tool before Sentry has a client and sends reports once it has one', () => {
    const client = getClient();
    vi.mocked(getClient).mockReturnValue(undefined);
    const registerTool = vi.fn();

    addFeedbackTool({ registerTool });
    const handler = registerTool.mock.lastCall![2];

    expect(handler(report)).toEqual({
      isError: true,
      content: [{ type: 'text', text: "Feedback isn't available on this server." }],
    });
    expect(captureFeedback).not.toHaveBeenCalled();

    vi.mocked(getClient).mockReturnValue(client);

    expect(handler(report)).toEqual({ content: [{ type: 'text', text: 'Feedback sent (ID event-id).' }] });
    expect(captureFeedback).toHaveBeenCalledTimes(1);
  });
});
