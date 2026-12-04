import { expect, it } from 'vitest';
import { createRunner } from '../../runner';

it('makes feedbackHint name the feedback tool of the server handling the call, for tools from createFeedbackTool', async ({
  signal,
}) => {
  const runner = createRunner(__dirname).start(signal);

  const result = await runner.makeRequest<Record<string, unknown>>('get', '/');

  expect(result).toEqual({
    orders: [
      {
        type: 'text',
        text: 'If this keeps failing after you adjust your request, report it to the Orders team with `submit_feedback`.',
      },
    ],
    billing: [
      {
        type: 'text',
        text: 'If this keeps failing after you adjust your request, report it to the Billing team with `submit_feedback`.',
      },
    ],
    // Outside a request, the last createFeedbackTool call wins
    outsideRequest:
      'If this keeps failing after you adjust your request, report it to the Payments team with `submit_feedback`.',
  });
});
