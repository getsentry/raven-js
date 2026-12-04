import { expect, test } from 'bun:test';
import worker, { Counter } from '../src/index';

// Test setups outside workerd often fake a Durable Object namespace whose `get()` returns the
// Durable Object instance itself. Its `#private` fields must keep working behind `withSentry`.
test('calls a Durable Object with private fields through a fake namespace', async () => {
  const counter = new Counter();
  const env = {
    COUNTER: {
      idFromName: (name: string) => ({ name, toString: () => name, equals: () => false }),
      idFromString: (id: string) => ({ toString: () => id, equals: () => false }),
      newUniqueId: () => ({ toString: () => 'unique', equals: () => false }),
      get: () => counter,
    },
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} };

  const response = await worker.fetch!(new Request('http://localhost/'), env as never, ctx as never);

  expect(response.status).toBe(200);
  expect(await response.text()).toBe('1');
});
