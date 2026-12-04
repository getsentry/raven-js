import { afterAll, describe, expect } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../../utils/runner';

describe('MCP server errors without tracing', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario.mjs', 'instrument.mjs', (createTestRunner, test) => {
    test('captures a tool error from an auto-instrumented server when tracing is off', async () => {
      await createTestRunner()
        .expect({
          event: event => {
            expect(event.exception?.values?.[0]).toMatchObject({
              value: 'Tool failed',
              mechanism: { type: 'auto.ai.mcp_server', handled: false, data: { error_type: 'tool_execution' } },
            });
          },
        })
        .start()
        .completed();
    });
  });
});
