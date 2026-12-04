import { GoogleGenAI } from '@google/genai';
import * as Sentry from '@sentry/node';
import express from 'express';
import { startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';

const USAGE = { total_input_tokens: 10, total_output_tokens: 6, total_thought_tokens: 2, total_tokens: 18 };

// `@google/genai` < 2.10 (a Stainless client) returns `outputs` and streams `content.delta` / `interaction.complete`.
// Later versions return `steps` and stream `step.delta` / `interaction.completed`.
function isLegacyClient(req) {
  return req.headers['x-stainless-lang'] !== undefined;
}

function interaction(req, text) {
  const { model, agent } = req.body;
  const output = isLegacyClient(req)
    ? { outputs: [{ type: 'text', text }] }
    : {
        steps: [
          { type: 'user_input', content: [{ type: 'text', text: 'echoed input' }] },
          { type: 'model_output', content: [{ type: 'text', text }] },
        ],
      };
  return { id: 'interaction-1', status: 'completed', model, agent, usage: USAGE, ...output };
}

function streamEvents(req) {
  const parts = ['Hello', ' world'];
  const done = { id: 'interaction-2', status: 'completed', model: req.body.model, usage: USAGE };
  if (isLegacyClient(req)) {
    return [
      ...parts.map(text => ({ event_type: 'content.delta', index: 0, delta: { type: 'text', text } })),
      { event_type: 'interaction.complete', interaction: done },
    ];
  }
  return [
    { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
    ...parts.map(text => ({ event_type: 'step.delta', index: 0, delta: { type: 'text', text } })),
    { event_type: 'step.stop', index: 0 },
    { event_type: 'interaction.completed', interaction: done },
  ];
}

function startMockGoogleGenAIServer() {
  const app = express();
  app.use(express.json());

  app.post('/:version/interactions', (req, res) => {
    if (req.body.model === 'error-model') {
      // A 400, not a 500: the client retries 5xx responses.
      res.status(400).json({ error: { code: 400, message: 'Bad request' } });
      return;
    }
    if (req.body.stream) {
      streamSseEvents(res, streamEvents(req));
      return;
    }
    res.send(interaction(req, req.body.agent ? 'Research report' : 'Hi there'));
  });

  return startMockServer(app);
}

async function run() {
  const server = await startMockGoogleGenAIServer();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new GoogleGenAI({ apiKey: 'mock-api-key', httpOptions: { baseUrl: server.url } });

    await client.interactions.create({
      model: 'gemini-2.5-flash',
      input: 'Hello',
      system_instruction: 'Be brief',
      generation_config: { temperature: 0.5 },
    });

    await client.interactions.create({ agent: 'deep-research-pro-preview-12-2025', input: 'Research Sentry' });

    const stream = await client.interactions.create({
      model: 'gemini-2.5-flash',
      input: 'Stream please',
      stream: true,
    });
    for await (const _ of stream) {
      // consume
    }

    try {
      await client.interactions.create({ model: 'error-model', input: 'Error test' });
    } catch {}
  });

  server.close();
}

run();
