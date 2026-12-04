import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem } from '@sentry-internal/test-utils';

test('sends feedback from a server built per request', async ({ baseURL }) => {
  const feedbackPromise = waitForEnvelopeItem('cloudflare-mcp', item => item[0].type === 'feedback');

  const response = await fetch(`${baseURL}/mcp?protocol=modern&case=feedback`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': 'submit_feedback',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'feedback-call',
      method: 'tools/call',
      params: {
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'cloudflare-feedback-client', version: '1.0.0' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
        name: 'submit_feedback',
        arguments: {
          task: 'report from an agent',
          kind: 'idea',
          impact: 'friction',
          description: 'Per-request server.',
        },
      },
    }),
  });

  expect(response.status).toBe(200);
  await expect(response.text()).resolves.toContain('Feedback sent');

  const [, feedback] = await feedbackPromise;
  expect(feedback).toMatchObject({
    contexts: {
      feedback: {
        source: 'mcp_agent',
        name: 'MCP agent (cloudflare-feedback-client)',
        message: 'Task: report from an agent\n\nPer-request server.',
      },
    },
  });
});
