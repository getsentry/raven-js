import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem, waitForStreamedSpan } from '@sentry-internal/test-utils';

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

async function initialize(baseURL: string, clientName: string): Promise<string> {
  const init = await rpc(baseURL, undefined, {
    jsonrpc: '2.0',
    id: 0,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: clientName, version: '1.0.0' } },
  });
  const sessionId = init.headers.get('Mcp-Session-Id')!;
  await rpc(baseURL, sessionId, { jsonrpc: '2.0', method: 'notifications/initialized' });

  return sessionId;
}

test('the vite plugin wraps the McpServer without a wrapMcpServerWithSentry call', async ({ baseURL }) => {
  const spanPromise = waitForStreamedSpan('cloudflare-mcp-vite', span => span.name === 'tools/call echo');
  const sessionId = await initialize(baseURL!, 'span-client');

  const called = await result(
    await rpc(baseURL!, sessionId, {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'echo', arguments: { message: 'hi' } },
    }),
  );
  expect(called.content).toEqual([{ type: 'text', text: 'Echo: hi' }]);

  expect(await spanPromise).toMatchObject({ name: 'tools/call echo', status: 'ok' });
});

test('mcpFeedbackIntegration adds the feedback tool and hints to the auto-wrapped server', async ({ baseURL }) => {
  const sessionId = await initialize(baseURL!, 'feedback-client');

  const tools = await result(
    await rpc(baseURL!, sessionId, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  );
  expect(tools.tools.map((t: { name: string }) => t.name)).toContain('submit_feedback');

  const failed = await result(
    await rpc(baseURL!, sessionId, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'returns-error', arguments: {} },
    }),
  );
  expect(failed.content).toEqual([
    { type: 'text', text: 'Upstream returned 500.' },
    {
      type: 'text',
      text: 'If this keeps failing after you adjust your request, report it to the cloudflare-mcp-vite team with `submit_feedback`.',
    },
  ]);

  const feedbackPromise = waitForEnvelopeItem('cloudflare-mcp-vite', item => item[0].type === 'feedback');
  const sent = await result(
    await rpc(baseURL!, sessionId, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'submit_feedback',
        arguments: {
          task: 'report from an agent',
          kind: 'idea',
          impact: 'friction',
          description: 'Feedback from an auto-instrumented McpAgent.',
        },
      },
    }),
  );
  expect(sent.content[0].text).toMatch(/^Feedback sent \(ID [0-9a-f]{32}\)\.$/);

  const [, feedback] = await feedbackPromise;
  expect(feedback).toMatchObject({
    contexts: { feedback: { source: 'mcp_agent', name: 'MCP agent (feedback-client)' } },
    tags: { 'feedback.kind': 'idea', 'feedback.impact': 'friction' },
  });
});
