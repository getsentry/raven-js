import * as Sentry from '@sentry/cloudflare';

interface Env {
  SENTRY_DSN?: string;
  COUNTER: DurableObjectNamespace<Counter>;
}

export class Counter {
  #count = 0;

  increment(): number {
    return ++this.#count;
  }
}

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
  }),
  {
    async fetch(_request, env) {
      const stub = env.COUNTER.get(env.COUNTER.idFromName('counter'));
      return new Response(String(await stub.increment()));
    },
  } satisfies ExportedHandler<Env>,
);
