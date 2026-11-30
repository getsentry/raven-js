import { captureFeedback, getClient, getIsolationScope } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureAgentFeedback, feedbackHint, getFeedbackToolDescription } from '../src/feedback';

vi.mock('@sentry/core', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, captureFeedback: vi.fn(() => 'event-id'), getClient: vi.fn() };
});

function mockClient({ dsn = 'https://key@o1.ingest.sentry.io/1', userInfo = true } = {}): void {
  vi.mocked(getClient).mockReturnValue({
    getDsn: () => (dsn ? {} : undefined),
    getDataCollectionOptions: () => ({ userInfo }),
  } as unknown as ReturnType<typeof getClient>);
}

describe('captureAgentFeedback', () => {
  beforeEach(() => {
    mockClient();
  });

  afterEach(() => {
    vi.clearAllMocks();
    getIsolationScope().setUser(null);
  });

  it('sends scrubbed feedback tagged with kind, impact and tool', () => {
    const result = captureAgentFeedback(
      {
        task: 'find slow endpoints',
        kind: 'missing',
        impact: 'blocked',
        description: 'No tool returns p95 latency. Contact jane@example.com with Bearer abc.def',
        toolName: 'search_traces',
      },
      { clientName: 'opencode', userId: '123' },
    );

    expect(result).toEqual({ ok: true, feedbackId: 'event-id' });
    expect(captureFeedback).toHaveBeenCalledWith(
      {
        source: 'mcp_agent',
        name: 'MCP agent (opencode) for user 123',
        message:
          'Task: find slow endpoints\nTool: search_traces\n\nNo tool returns p95 latency. Contact [REDACTED_EMAIL] with Bearer [REDACTED_TOKEN]',
        tags: { 'feedback.kind': 'missing', 'feedback.impact': 'blocked', 'feedback.tool': 'search_traces' },
      },
      {},
      expect.anything(),
    );
  });

  it('applies the custom scrubber after the built-in one', () => {
    captureAgentFeedback(
      { task: 'read logs', kind: 'broken', impact: 'friction', description: 'Bucket s3://acme-prod failed' },
      { scrub: message => message.replace(/s3:\/\/\S+/g, '[REDACTED_PATH]') },
    );

    expect(captureFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Task: read logs\n\nBucket [REDACTED_PATH] failed' }),
      {},
      expect.anything(),
    );
  });

  it('names the user from the scope when no user ID is passed', () => {
    getIsolationScope().setUser({ id: '42' });

    captureAgentFeedback({ task: 'x', kind: 'idea', impact: 'friction', description: 'Add p95 latency.' });

    expect(captureFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'MCP agent for user 42' }),
      {},
      expect.anything(),
    );
  });

  it('leaves the user out of the name when dataCollection.userInfo is false', () => {
    mockClient({ userInfo: false });

    captureAgentFeedback(
      { task: 'x', kind: 'idea', impact: 'friction', description: 'Add p95 latency.' },
      { clientName: 'cursor', userId: '123' },
    );

    expect(captureFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'MCP agent (cursor)' }),
      {},
      expect.anything(),
    );
  });

  it.each(['placeholder', 'N/A', ' noop ', 'TODO.', 'test'])('rejects the filler description %j', description => {
    const result = captureAgentFeedback({ task: 'x', kind: 'idea', impact: 'friction', description });

    expect(result).toEqual({ ok: false, error: expect.stringContaining('`description` is a placeholder') });
    expect(captureFeedback).not.toHaveBeenCalled();
  });

  it('caps the message at 4096 characters', () => {
    captureAgentFeedback({ task: 'x', kind: 'idea', impact: 'friction', description: 'a'.repeat(5000) });

    expect(captureFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ message: `Task: x\n\n${'a'.repeat(4096 - 'Task: x\n\n'.length)}` }),
      {},
      expect.anything(),
    );
  });
});

describe('feedbackHint', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('points the agent at the feedback tool', () => {
    mockClient();

    expect(feedbackHint('If this keeps failing')).toBe(
      "If this keeps failing, report it to this server's maintainers with `submit_feedback`.",
    );
    expect(feedbackHint('If no tool can do this', { toolName: 'submit_feedback_to_acme_team' })).toBe(
      "If no tool can do this, report it to this server's maintainers with `submit_feedback_to_acme_team`.",
    );
  });

  it('names a custom recipient', () => {
    mockClient();

    expect(feedbackHint('If this keeps failing', { recipient: 'the Sentry MCP team' })).toBe(
      'If this keeps failing, report it to the Sentry MCP team with `submit_feedback`.',
    );
  });

  it('returns an empty string when Sentry has no DSN', () => {
    mockClient({ dsn: '' });

    expect(feedbackHint('If this keeps failing')).toBe('');
  });
});

describe('getFeedbackToolDescription', () => {
  it('names the server when given', () => {
    expect(getFeedbackToolDescription({ serverName: 'Acme' })).toContain('Report friction with the Acme MCP server');
    expect(getFeedbackToolDescription()).toContain('Report friction with this MCP server');
  });

  it('tells agents to call it only for problems with this server', () => {
    const description = getFeedbackToolDescription();

    expect(description).toContain('only when one of its tools was missing, failed, or got in the way');
    expect(description).toContain('never use it to log progress or to test it');
  });
});
