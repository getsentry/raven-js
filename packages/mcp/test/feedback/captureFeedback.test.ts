import { captureFeedback, getClient, getIsolationScope } from '@sentry/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  captureAgentFeedback,
  feedbackHint,
  formatFeedbackHint,
  getFeedbackToolDescription,
  setRegisteredFeedbackTool,
} from '../../src/feedback/captureFeedback';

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
    expect(captureFeedback).toHaveBeenCalledWith({
      source: 'mcp_agent',
      name: 'MCP agent (opencode) for user 123',
      message:
        'Task: find slow endpoints\nTool: search_traces\n\nNo tool returns p95 latency. Contact [REDACTED_EMAIL] with Bearer [REDACTED_TOKEN]',
      tags: { 'feedback.kind': 'missing', 'feedback.impact': 'blocked', 'feedback.tool': 'search_traces' },
    });
  });

  it.each([
    'sk-proj-Ab3_dE5-fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5z',
    'sk-svcacct-Ab3dE5fG7hI9jK1lM3nO5pQ7rS9tU1',
    'sk-ant-api03-Ab3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3_xY5z-AA',
    `sk-${'a1B2'.repeat(12)}`,
  ])('removes the API key %s', key => {
    captureAgentFeedback({
      task: 'call api',
      kind: 'broken',
      impact: 'blocked',
      description: `Used ${key} and got 401`,
    });

    expect(captureFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Task: call api\n\nUsed [REDACTED_API_KEY] and got 401' }),
    );
  });

  it('returns an error and sends nothing while Sentry has no client', () => {
    vi.mocked(getClient).mockReturnValue(undefined);

    const result = captureAgentFeedback({
      task: 'find orders',
      kind: 'broken',
      impact: 'blocked',
      description: 'Failed.',
    });

    expect(result).toEqual({ ok: false, error: "Feedback isn't available on this server." });
    expect(captureFeedback).not.toHaveBeenCalled();
  });

  it('applies the custom scrubber after the built-in one', () => {
    captureAgentFeedback(
      { task: 'read logs', kind: 'broken', impact: 'friction', description: 'Bucket s3://acme-prod failed' },
      { scrub: message => message.replace(/s3:\/\/\S+/g, '[REDACTED_PATH]') },
    );

    expect(captureFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'Task: read logs\n\nBucket [REDACTED_PATH] failed' }),
    );
  });

  it('names the user from the scope when no user ID is passed', () => {
    getIsolationScope().setUser({ id: '42' });

    captureAgentFeedback({ task: 'x', kind: 'idea', impact: 'friction', description: 'Add p95 latency.' });

    expect(captureFeedback).toHaveBeenCalledWith(expect.objectContaining({ name: 'MCP agent for user 42' }));
  });

  it('leaves the user out of the name when dataCollection.userInfo is false', () => {
    mockClient({ userInfo: false });

    captureAgentFeedback(
      { task: 'x', kind: 'idea', impact: 'friction', description: 'Add p95 latency.' },
      { clientName: 'cursor', userId: '123' },
    );

    expect(captureFeedback).toHaveBeenCalledWith(expect.objectContaining({ name: 'MCP agent (cursor)' }));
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
    );
  });
});

describe('feedbackHint', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('returns an empty string until a feedback tool is made', () => {
    mockClient();

    expect(feedbackHint()).toBe('');
  });

  it('points the agent at the feedback tool', () => {
    mockClient();
    setRegisteredFeedbackTool({ name: 'submit_feedback', recipient: undefined, server: undefined }, () => undefined);

    expect(feedbackHint()).toBe(
      "If this keeps failing after you adjust your request, report it to this server's team with `submit_feedback`.",
    );
    expect(feedbackHint('If no tool can do this')).toBe(
      "If no tool can do this, report it to this server's team with `submit_feedback`.",
    );
  });

  it('formats a hint for a given tool and recipient', () => {
    expect(formatFeedbackHint('report_issue', 'the Sentry MCP team')).toBe(
      'If this keeps failing after you adjust your request, report it to the Sentry MCP team with `report_issue`.',
    );
  });

  it('returns an empty string when Sentry has no DSN', () => {
    mockClient({ dsn: '' });

    expect(feedbackHint()).toBe('');
  });
});

describe('getFeedbackToolDescription', () => {
  it('names the server when given', () => {
    expect(getFeedbackToolDescription({ serverName: 'Acme' })).toContain('Report friction with the Acme server');
    expect(getFeedbackToolDescription()).toContain('Report friction with this MCP server');
  });

  it('tells agents to call it only for problems with this server', () => {
    const description = getFeedbackToolDescription();

    expect(description).toContain('only when one of its tools was missing, failed, or got in the way');
    expect(description).toContain('never use it to log progress or to test it');
  });
});
