import { afterAll, describe } from 'vitest';
import { cleanupChildProcesses, createEsmAndCjsTests } from '../../../utils/runner';
import { expectInteractionSpans } from './interactions-assertions';

describe('Google GenAI integration (interactions)', () => {
  afterAll(() => {
    cleanupChildProcesses();
  });

  createEsmAndCjsTests(__dirname, 'scenario-interactions.mjs', 'instrument-with-pii.mjs', (createRunner, test) => {
    test('instruments interactions.create', async () => {
      const runner = createRunner().ignore('event');
      const spansPromise = runner.collectStreamedSpansUntilSegment('main');

      await runner.start().completed();

      expectInteractionSpans(await spansPromise);
    });
  });
});
