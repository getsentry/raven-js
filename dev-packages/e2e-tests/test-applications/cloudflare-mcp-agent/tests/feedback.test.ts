import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem } from '@sentry-internal/test-utils';

async function rpc(baseURL: string, sessionId: string | undefined, body: unknown): Promise<Response> {
  return fetch(`${baseURL}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function result(response: Response): Promise<any> {
  const text = await response.text();
  const data = text
    .split('\n')
    .filter(line => line.startsWith('data: '))
    .at(-1);
  return JSON.parse(data ? data.slice(6) : text).result;
}

test('mcpFeedbackIntegration registers the feedback tool on the McpAgent server and sends reports', async ({
  baseURL,
}) => {
  const init = await rpc(baseURL!, undefined, {
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'feedback-client', version: '1.0.0' },
    },
  });
  const sessionId = init.headers.get('Mcp-Session-Id')!;
  await rpc(baseURL!, sessionId, { jsonrpc: '2.0', method: 'notifications/initialized' });

  const tools = await result(
    await rpc(baseURL!, sessionId, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  );
  expect(tools.tools.map((t: { name: string }) => t.name)).toContain('submit_feedback');

  const feedbackPromise = waitForEnvelopeItem('cloudflare-mcp-agent', item => item[0].type === 'feedback');
  const sent = await result(
    await rpc(baseURL!, sessionId, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'submit_feedback',
        arguments: {
          task: 'report from an agent',
          kind: 'idea',
          impact: 'friction',
          description: 'Feedback from a Cloudflare McpAgent.',
        },
      },
    }),
  );
  expect(sent.content[0].text).toMatch(/^Feedback sent \(ID [0-9a-f]{32}\)\.$/);

  const [, feedback] = await feedbackPromise;
  expect(feedback).toMatchObject({
    contexts: {
      feedback: {
        source: 'mcp_agent',
        name: 'MCP agent (feedback-client)',
        message: 'Task: report from an agent\n\nFeedback from a Cloudflare McpAgent.',
      },
    },
    tags: { 'feedback.kind': 'idea', 'feedback.impact': 'friction' },
  });
});

test('McpAgent adds the feedback hint to every kind of tool failure', async ({ baseURL }) => {
  const init = await rpc(baseURL!, undefined, {
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'hint-client', version: '1.0.0' },
    },
  });
  const sessionId = init.headers.get('Mcp-Session-Id')!;
  await rpc(baseURL!, sessionId, { jsonrpc: '2.0', method: 'notifications/initialized' });

  const hint = {
    type: 'text',
    text: 'If this keeps failing after you adjust your request, report it to the cloudflare-mcp-agent team with `submit_feedback`.',
  };
  const failures = [
    // A thrown error whose `message` has only a getter
    ['aborted-fetch', expect.stringContaining('aborted')],
    // An error result returned by the tool
    ['returns-error', 'Upstream returned 500.'],
    // Output the SDK rejects against the tool's `outputSchema`
    ['bad-output', expect.stringContaining('Output validation error')],
  ] as const;

  for (const [index, [name, text]] of failures.entries()) {
    const called = await result(
      await rpc(baseURL!, sessionId, {
        jsonrpc: '2.0',
        id: index + 1,
        method: 'tools/call',
        params: { name, arguments: {} },
      }),
    );

    expect(called.isError).toBe(true);
    expect(called.content).toEqual([{ type: 'text', text }, hint]);
  }
});
