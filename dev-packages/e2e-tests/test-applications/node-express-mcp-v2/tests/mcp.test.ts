import { expect, test } from '@playwright/test';
import { waitForEnvelopeItem, waitForError, waitForStreamedSpan, getSpanOp } from '@sentry-internal/test-utils';
import { Client } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

test.skip(process.env.MCP_SDK_OTEL === '1', 'Covered by mcp-sdk-otel.test.ts');

// The server in this app is never wrapped with `wrapMcpServerWithSentry` — spans are produced
// solely by the auto-instrumenting `mcpServer` integration.
test('auto-instruments a stable MCP SDK v2 server (no manual wrap)', async ({ baseURL }) => {
  const transport = new StreamableHTTPClientTransport(new URL(`${baseURL}/mcp`));

  const client = new Client({
    name: 'test-client-v2',
    version: '1.0.0',
  });

  const initializeSegmentPromise = waitForStreamedSpan(
    'node-express-mcp-v2',
    segment => segment.is_segment && segment.name === 'initialize',
  );

  await client.connect(transport);

  await test.step('initialize handshake', async () => {
    const initializeSegment = await initializeSegmentPromise;
    expect(initializeSegment).toBeDefined();
    expect(getSpanOp(initializeSegment)).toEqual('mcp.server');
    expect(initializeSegment.attributes?.['mcp.method.name']?.value).toEqual('initialize');
    expect(initializeSegment.attributes?.['mcp.client.name']?.value).toEqual('test-client-v2');
    expect(initializeSegment.attributes?.['mcp.server.name']?.value).toEqual('Echo-V2');
    expect(initializeSegment.attributes?.['mcp.transport']?.value).toMatch(/StreamableHTTPServerTransport/);
  });

  await test.step('registerTool handler', async () => {
    const toolSegmentPromise = waitForStreamedSpan(
      'node-express-mcp-v2',
      segment => segment.is_segment && segment.name === 'tools/call echo',
    );

    const toolResult = await client.callTool({
      name: 'echo',
      arguments: {
        message: 'foobar',
      },
    });

    expect(toolResult).toMatchObject({
      content: [
        {
          text: 'Tool echo: foobar',
          type: 'text',
        },
      ],
    });

    const toolSegment = await toolSegmentPromise;
    expect(toolSegment).toBeDefined();
    expect(getSpanOp(toolSegment)).toEqual('mcp.server');
    expect(toolSegment.attributes?.['mcp.method.name']?.value).toEqual('tools/call');
    expect(toolSegment.attributes?.['mcp.tool.name']?.value).toEqual('echo');
    // Proves span was completed with results (span correlation worked end-to-end)
    expect(toolSegment.attributes?.['mcp.tool.result.content_count']?.value).toEqual(1);
  });

  await test.step('registerResource handler', async () => {
    const resourceSegmentPromise = waitForStreamedSpan(
      'node-express-mcp-v2',
      segment => segment.is_segment && segment.name === 'resources/read',
    );

    const resourceResult = await client.readResource({
      uri: 'echo://foobar',
    });

    expect(resourceResult).toMatchObject({
      contents: [{ text: 'Resource echo: foobar', uri: 'echo://foobar' }],
    });

    const resourceSegment = await resourceSegmentPromise;
    expect(resourceSegment).toBeDefined();
    expect(getSpanOp(resourceSegment)).toEqual('mcp.server');
    expect(resourceSegment.attributes?.['mcp.method.name']?.value).toEqual('resources/read');
  });

  await test.step('registerPrompt handler', async () => {
    const promptSegmentPromise = waitForStreamedSpan(
      'node-express-mcp-v2',
      segment => segment.is_segment && segment.name === 'prompts/get echo',
    );

    const promptResult = await client.getPrompt({
      name: 'echo',
      arguments: {
        message: 'foobar',
      },
    });

    expect(promptResult).toMatchObject({
      messages: [
        {
          content: {
            text: 'Please process this message: foobar',
            type: 'text',
          },
          role: 'user',
        },
      ],
    });

    const promptSegment = await promptSegmentPromise;
    expect(promptSegment).toBeDefined();
    expect(getSpanOp(promptSegment)).toEqual('mcp.server');
    expect(promptSegment.attributes?.['mcp.method.name']?.value).toEqual('prompts/get');
  });

  await test.step('error tool sets span status to error', async () => {
    // The feedback hint is added for the agent, but the Sentry error keeps the original message.
    const errorPromise = waitForError(
      'node-express-mcp-v2',
      event => event.exception?.values?.some(value => value.value?.startsWith('intentional error')) ?? false,
    );
    const toolSegmentPromise = waitForStreamedSpan(
      'node-express-mcp-v2',
      segment => segment.is_segment && segment.name === 'tools/call always-error',
    );

    try {
      await client.callTool({ name: 'always-error', arguments: {} });
    } catch {
      // Expected: MCP SDK throws when the tool returns a JSON-RPC error
    }

    const toolSegment = await toolSegmentPromise;
    expect(toolSegment).toBeDefined();
    expect(getSpanOp(toolSegment)).toEqual('mcp.server');
    expect(toolSegment?.status).toEqual('error');

    const error = await errorPromise;
    expect(error.exception?.values?.at(-1)?.value).toBe('intentional error for span status testing');
  });

  await test.step('lists the tool with its input schema', async () => {
    const { tools } = await client.listTools();
    const feedbackTool = tools.find(tool => tool.name === 'submit_feedback');

    expect(feedbackTool?.description).toContain('Report friction with the Echo-V2 server');
    expect(feedbackTool?.inputSchema).toMatchObject({
      type: 'object',
      properties: {
        kind: { enum: ['missing', 'broken', 'confusing', 'idea'] },
        impact: { enum: ['blocked', 'worked_around', 'friction'] },
      },
      required: expect.arrayContaining(['task', 'kind', 'impact', 'description']),
    });
  });

  await test.step('sends a report as user feedback', async () => {
    const feedbackPromise = waitForEnvelopeItem('node-express-mcp-v2', item => item[0].type === 'feedback');

    const result = await client.callTool({
      name: 'submit_feedback',
      arguments: {
        task: 'echo a message',
        kind: 'broken',
        impact: 'worked_around',
        description: 'echo dropped the trailing newline. Token Bearer abc.def leaked.',
        toolName: 'echo',
      },
    });

    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringMatching(/^Feedback sent \(ID [0-9a-f]{32}\)\.$/) },
    ]);
    expect(result.structuredContent).toEqual({ feedbackId: expect.stringMatching(/^[0-9a-f]{32}$/) });

    const [, feedback] = await feedbackPromise;
    expect(feedback).toMatchObject({
      type: 'feedback',
      contexts: {
        feedback: {
          source: 'mcp_agent',
          name: 'MCP agent (test-client-v2)',
          message:
            'Task: echo a message\nTool: echo\n\necho dropped the trailing newline. Token Bearer [REDACTED_TOKEN] leaked.',
        },
      },
      tags: { 'feedback.kind': 'broken', 'feedback.impact': 'worked_around', 'feedback.tool': 'echo' },
    });
  });

  await test.step('rejects filler reports', async () => {
    const result = await client.callTool({
      name: 'submit_feedback',
      arguments: { task: 'echo a message', kind: 'idea', impact: 'friction', description: 'N/A' },
    });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([{ type: 'text', text: expect.stringContaining('`description` is a placeholder') }]);
  });

  await test.step('points the agent at the feedback tool on errors', async () => {
    const result = await client.callTool({ name: 'always-error', arguments: {} });

    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringContaining('intentional error for span status testing') },
      {
        type: 'text',
        text: 'If this keeps failing after you adjust your request, report it to the Echo-V2 team with `submit_feedback`.',
      },
    ]);
  });

  await test.step('adds the hint to every kind of tool failure', async () => {
    const hint = {
      type: 'text',
      text: 'If this keeps failing after you adjust your request, report it to the Echo-V2 team with `submit_feedback`.',
    };
    const failures = [
      // A thrown error whose `message` has only a getter
      ['aborted-fetch', expect.stringContaining('aborted')],
      // An error result returned by the tool
      ['returns-error', 'Upstream returned 500.'],
      // Output the SDK rejects against the tool's `outputSchema`
      ['bad-output', expect.stringContaining('Output validation error')],
      // The SDK's own text for an array `structuredContent`, kept ahead of the hint
      ['structured-error', '["quota exceeded","retry in 60s"]'],
    ] as const;

    for (const [name, text] of failures) {
      const result = await client.callTool({ name, arguments: {} });

      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: 'text', text }, hint]);
    }
  });

  // Runs last: the feedback tool stays disabled for the rest of the app's life.
  await test.step('stops pointing at the feedback tool once it is disabled', async () => {
    await client.callTool({ name: 'disable-feedback', arguments: {} });

    const { tools } = await client.listTools();
    expect(tools.map(tool => tool.name)).not.toContain('submit_feedback');

    const result = await client.callTool({ name: 'always-error', arguments: {} });
    expect(result.isError).toBe(true);
    expect(result.content).toEqual([
      { type: 'text', text: expect.stringContaining('intentional error for span status testing') },
    ]);
    expect(JSON.stringify(result.content)).not.toContain('submit_feedback');
  });

  await client.close();
});
