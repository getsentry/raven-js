import * as Sentry from '@sentry/node';
import express from 'express';
import OpenAI from 'openai';
import { startMockServer, streamSseEvents } from '@sentry-internal/node-integration-tests';

function startMockApi() {
  const app = express();
  app.use(express.json());

  app.post('/openai/chat/completions', (req, res) => {
    const { model, stream } = req.body;
    const id = stream ? 'chatcmpl-stream' : 'chatcmpl-request';

    if (!stream) {
      res.send({
        id,
        object: 'chat.completion',
        created: 1677652288,
        model,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Paris.' }, finish_reason: 'stop' }],
      });
      return;
    }

    streamSseEvents(
      res,
      [
        {
          id,
          object: 'chat.completion.chunk',
          created: 1677652300,
          model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        },
      ],
      { done: true },
    );
  });

  return startMockServer(app);
}

const messages = [{ role: 'user', content: 'What is the capital of France?' }];

async function askForCapital(client) {
  return client.chat.completions.create({ model: 'gpt-4o', messages });
}

async function startCapitalStream(client) {
  return client.chat.completions.create({ model: 'gpt-4o', messages, stream: true });
}

async function consumeStream(stream) {
  for await (const chunk of stream) {
    void chunk;
  }
}

async function run() {
  const server = await startMockApi();

  await Sentry.startSpan({ op: 'function', name: 'main' }, async () => {
    const client = new OpenAI({ baseURL: `${server.url}/openai`, apiKey: 'mock-api-key' });
    await askForCapital(client);
    await consumeStream(await startCapitalStream(client));
  });

  server.close();
}

run();
