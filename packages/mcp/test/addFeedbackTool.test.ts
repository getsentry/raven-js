import { captureFeedback, getClient } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addFeedbackTool } from '../src/addFeedbackTool';
import { feedbackInputSchema } from '../src/feedback';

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
