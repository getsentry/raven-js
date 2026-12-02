import * as Sentry from '@sentry/cloudflare';
import { DurableObject } from 'cloudflare:workers';

interface Env {
  SENTRY_DSN: string;
  MY_DURABLE_OBJECT: DurableObjectNamespace<MyDurableObjectBase>;
}

class MyDurableObjectBase extends DurableObject<Env> {
  async sayHello(name: string): Promise<string> {
    return `Hello, ${name}!`;
  }

  async greetThrough(other: DurableObjectStub<MyDurableObjectBase>): Promise<string> {
    return other.sayHello('stub');
  }
}

export const MyDurableObject = Sentry.instrumentDurableObjectWithSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
  }),
  MyDurableObjectBase,
);

export default Sentry.withSentry(
  (env: Env) => ({
    dsn: env.SENTRY_DSN,
    tracesSampleRate: 1.0,
  }),
  {
    async fetch(request, env) {
      const url = new URL(request.url);
      const id = env.MY_DURABLE_OBJECT.idFromName('test');
      const stub = env.MY_DURABLE_OBJECT.get(id);

      if (url.pathname === '/rpc/pass-stub') {
        return new Response(await stub.greetThrough(env.MY_DURABLE_OBJECT.getByName('other')));
      }

      if (url.pathname === '/rpc/hello') {
        return new Response(await stub.sayHello('World'));
      }

      // Sentinel: makes the absence of a DO transaction deterministic. It is sent after the RPC
      // call, so once it arrives everything the RPC call could have produced has arrived too.
      if (url.pathname === '/sentinel') {
        return new Response('Sentinel');
      }

      return new Response('Not found', { status: 404 });
    },
  } satisfies ExportedHandler<Env>,
);
