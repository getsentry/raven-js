import * as Sentry from '@sentry/node';
import { generateText, stepCountIs, tool } from 'ai';
import { z } from 'zod';

const usage = { inputTokens: 10, outputTokens: 20, totalTokens: 30 };

let callCount = 0;
const doGenerate = async () => {
  if (callCount++ === 0) {
    return {
      content: [
        {
          type: 'tool-call',
          toolCallId: 'call-1',
          toolName: 'getWeather',
          input: JSON.stringify({ location: 'San Francisco' }),
        },
      ],
      finishReason: 'tool-calls',
      usage,
      warnings: [],
    };
  }
  return {
    content: [{ type: 'text', text: 'Sunny, 72°F.' }],
    finishReason: 'stop',
    usage,
    warnings: [],
  };
};
// ai resolves the model again on every step, so step 2 receives our wrapper back.
const model = {
  specificationVersion: 'v2',
  provider: 'mock-provider',
  modelId: 'mock-model-v2',
  supportedUrls: {},
  doGenerate,
};

async function run() {
  await Sentry.startSpan({ op: 'function', name: 'main' }, async span => {
    await generateText({
      experimental_telemetry: { isEnabled: true },
      model,
      tools: {
        getWeather: tool({
          description: 'Get the current weather for a location',
          inputSchema: z.object({ location: z.string() }),
          execute: async ({ location }) => `Weather in ${location}: Sunny, 72°F`,
        }),
      },
      stopWhen: stepCountIs(5),
      prompt: 'What is the weather in San Francisco?',
    });

    span.setAttribute('test.model_mutated', model.doGenerate !== doGenerate);
  });
}

run();
