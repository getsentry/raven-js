import { expect, it } from 'vitest';
import { createRunner } from '../../../../runner';

it('wraps an McpServer the vite plugin instrumented, so mcpFeedbackIntegration adds the feedback tool', async ({
  signal,
}) => {
  const runner = createRunner(__dirname)
    .ignore('event')
    .unordered()
    .expect(envelope => {
      const [, feedback] = envelope[1][0] as [unknown, Record<string, any>];
      expect(feedback).toMatchObject({
        type: 'feedback',
        contexts: { feedback: { source: 'mcp_agent', name: 'MCP agent (test-client)' } },
        tags: { 'feedback.kind': 'idea', 'feedback.impact': 'friction' },
      });
    })
    .start(signal);

  const spansPromise = runner.collectStreamedSpans(spans => spans.some(span => span.name === 'tools/call echo'));

  const result = await runner.makeRequest<Record<string, unknown>>('get', '/');

  expect(result).toEqual({
    tools: ['submit_feedback', 'echo', 'returns-error'],
    echo: [{ type: 'text', text: 'Echo: hi' }],
    failed: [
      { type: 'text', text: 'Upstream returned 500.' },
      {
        type: 'text',
        text: 'If this keeps failing after you adjust your request, report it to the mcp-server-worker team with `submit_feedback`.',
      },
    ],
    feedback: [{ type: 'text', text: expect.stringMatching(/^Feedback sent \(ID [0-9a-f]{32}\)\.$/) }],
  });

  // Only `wrapMcpServerWithSentry` creates MCP spans, so this one shows the plugin wrapped the server.
  expect((await spansPromise).find(span => span.name === 'tools/call echo')).toBeDefined();

  await runner.completed();
});
