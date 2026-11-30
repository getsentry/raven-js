import type { ExecutionContext } from '@cloudflare/workers-types';
import type { Event } from '@sentry/core';
import * as SentryCore from '@sentry/core';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { instrumentAgentWithSentry, instrumentDurableObjectWithSentry } from '../src';
import { _INTERNAL_wrapUnlessInstrumented, getInstrumented } from '../src/instrument';
import { resetSdk } from './testUtils';

describe('instrumentDurableObjectWithSentry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetSdk();
  });

  it('Generic functionality', () => {
    const options = vi.fn().mockReturnValue({});
    const instrumented = instrumentDurableObjectWithSentry(options, vi.fn());
    expect(instrumented).toBeTypeOf('function');
    expect(() => Reflect.construct(instrumented, [])).not.toThrow();
    expect(options).toHaveBeenCalledOnce();
  });

  it('Instruments sync prototype methods and defines implementation in the object', () => {
    const testClass = class {
      method() {
        return 'sync-result';
      }
    };
    const obj = Reflect.construct(instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any), []);
    expect(obj.method).toBe(obj.method);

    const result = obj.method();
    expect(result).not.toBeInstanceOf(Promise);
    expect(result).toEqual('sync-result');
  });

  it('Instruments async prototype methods and returns a promise', async () => {
    const testClass = class {
      async asyncMethod() {
        return 'async-result';
      }
    };
    const obj = Reflect.construct(instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any), []);
    expect(obj.asyncMethod).toBe(obj.asyncMethod);

    const result = obj.asyncMethod();
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toBe('async-result');
  });

  it('Instruments prototype methods without "sticking" to the options', () => {
    const mockContext = {
      waitUntil: vi.fn(),
    } as any;
    const mockEnv = {} as any; // Environment mock
    const initCore = vi.spyOn(SentryCore, 'initAndBind');
    vi.spyOn(SentryCore, 'getClient').mockReturnValue(undefined);
    const options = vi
      .fn()
      .mockReturnValueOnce({
        orgId: 1,
        cacheClient: false,
      })
      .mockReturnValueOnce({
        orgId: 2,
        cacheClient: false,
      });
    const testClass = class {
      method() {}
    };
    // RPC spans are only created when Sentry RPC metadata is present on the call
    const rpcMeta = { __sentry_rpc_meta__: { 'sentry-trace': 'trace-data' } };
    const instance1 = Reflect.construct(instrumentDurableObjectWithSentry(options, testClass as any), [
      mockContext,
      mockEnv,
    ]);
    instance1.method(rpcMeta);

    const instance2 = Reflect.construct(instrumentDurableObjectWithSentry(options, testClass as any), [
      mockContext,
      mockEnv,
    ]);
    instance2.method(rpcMeta);

    expect(initCore).nthCalledWith(1, expect.any(Function), expect.objectContaining({ orgId: 1 }));
    expect(initCore).nthCalledWith(2, expect.any(Function), expect.objectContaining({ orgId: 2 }));
  });

  // Regression for #22328
  // built-in handlers live on the class prototype.
  // ensureInstrumented keys its global cache on the original function
  // reference, so without per-instance binding a second instance in the
  // same isolate reuses the first instance's wrapper.
  it('Built-in handlers do not stick to the first instance options across a shared isolate', async () => {
    const mockContext = {
      waitUntil: vi.fn(),
    } as any;
    const mockEnv = {} as any;
    const initCore = vi.spyOn(SentryCore, 'initAndBind');
    vi.spyOn(SentryCore, 'getClient').mockReturnValue(undefined);
    const options = vi
      .fn()
      .mockReturnValueOnce({ orgId: 1, cacheClient: false })
      .mockReturnValueOnce({ orgId: 2, cacheClient: false });

    const testClass = class {
      webSocketMessage() {}
    };
    const Instrumented = instrumentDurableObjectWithSentry(options, testClass as any);

    const instance1 = Reflect.construct(Instrumented, [mockContext, mockEnv]);
    const instance2 = Reflect.construct(Instrumented, [mockContext, mockEnv]);

    // Each instance must get its own wrapper, not the first instance's cached proxy.
    expect(instance2.webSocketMessage).not.toBe(instance1.webSocketMessage);

    await instance1.webSocketMessage();
    await instance2.webSocketMessage();

    expect(initCore).nthCalledWith(1, expect.any(Function), expect.objectContaining({ orgId: 1 }));
    expect(initCore).nthCalledWith(2, expect.any(Function), expect.objectContaining({ orgId: 2 }));
  });

  it('does not create RPC spans without metadata', () => {
    const startSpanSpy = vi.spyOn(SentryCore, 'startSpan');
    vi.spyOn(SentryCore, 'getClient').mockReturnValue(undefined);

    const testClass = class {
      rpcMethod() {
        return 'result';
      }
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, []);

    expect(obj.rpcMethod()).toBe('result');
    expect(startSpanSpy).not.toHaveBeenCalled();
  });

  it('Invokes prototype methods with the instance as receiver', () => {
    const testClass = class {
      method() {
        return this;
      }
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, []);

    // The instance is not proxied, so the receiver is the instance itself — this is what keeps
    // native private fields working (#23040)
    const result = obj.method();
    expect(result).toBe(obj);
    expect(typeof result.method).toBe('function');

    // Methods should be cached (same reference on repeated access)
    expect(obj.method).toBe(obj.method);
  });

  // Hibernation-woken WebSocket messages and alarms arrive as their own invocations with no
  // enclosing instrumented handler, so each must open a fresh isolation scope. The Durable Object
  // instance outlives them, so a leak here would follow the isolate for its remaining lifetime.
  it('Runtime-invoked built-in handlers each get their own isolation scope', async () => {
    const events: Event[] = [];
    const waits: Promise<unknown>[] = [];
    const mockContext = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waits.push(promise);
      }),
    } as any;

    const testClass = class {
      webSocketMessage(_ws: unknown, message: string) {
        if (message === 'seed') {
          SentryCore.setTag('seeded_tag', 'from-seeding-message');
          SentryCore.setUser({ id: 'user-from-seeding-message' });
        }

        SentryCore.captureMessage(message);
      }

      alarm() {
        SentryCore.captureMessage('alarm');
      }
    };
    const obj = Reflect.construct(
      instrumentDurableObjectWithSentry(
        () => ({
          dsn: 'https://public@dsn.ingest.sentry.io/1337',
          beforeSend(event: Event) {
            events.push(event);
            return null;
          },
        }),
        testClass as any,
      ),
      [mockContext, {} as any],
    );

    await obj.webSocketMessage({}, 'seed');
    await Promise.all(waits.splice(0));
    await obj.webSocketMessage({}, 'probe');
    await Promise.all(waits.splice(0));
    await obj.alarm();
    await Promise.all(waits);

    // Guards the assertions below against passing vacuously.
    expect(events[0]?.tags).toEqual(expect.objectContaining({ seeded_tag: 'from-seeding-message' }));
    expect(events[0]?.user).toEqual({ id: 'user-from-seeding-message' });

    expect(events[1]?.message).toBe('probe');
    expect(events[1]?.tags?.seeded_tag).toBeUndefined();
    expect(events[1]?.user).toBeUndefined();

    expect(events[2]?.message).toBe('alarm');
    expect(events[2]?.tags?.seeded_tag).toBeUndefined();
    expect(events[2]?.user).toBeUndefined();
  });

  // Work the constructor starts shares one scope, so a handler it calls must not reuse that scope.
  it('Built-in handlers called from work the constructor started each get their own isolation scope', async () => {
    const events: Event[] = [];
    const waits: Promise<unknown>[] = [];
    const mockContext = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waits.push(promise);
      }),
      blockConcurrencyWhile: (callback: () => Promise<unknown>) => Promise.resolve().then(callback),
    } as any;

    const testClass = class {
      initialized: Promise<void>;

      constructor(ctx: { blockConcurrencyWhile(callback: () => Promise<void>): Promise<void> }) {
        this.initialized = ctx.blockConcurrencyWhile(async () => {
          await this.webSocketMessage({}, 'seed');
          await this.webSocketMessage({}, 'probe');
        });
      }

      webSocketMessage(_ws: unknown, message: string) {
        if (message === 'seed') {
          SentryCore.setTag('seeded_tag', 'from-seeding-message');
          SentryCore.setUser({ id: 'user-from-seeding-message' });
        }

        SentryCore.captureMessage(message);
      }
    };
    const obj = Reflect.construct(
      instrumentDurableObjectWithSentry(
        () => ({
          dsn: 'https://public@dsn.ingest.sentry.io/1337',
          beforeSend(event: Event) {
            events.push(event);
            return null;
          },
        }),
        testClass as any,
      ),
      [mockContext, {} as any],
    );

    await obj.initialized;
    await Promise.all(waits);

    expect(events.map(event => event.message)).toEqual(['seed', 'probe']);
    // Guards the assertions below against passing vacuously.
    expect(events[0]?.tags?.seeded_tag).toBe('from-seeding-message');
    expect(events[0]?.user).toEqual({ id: 'user-from-seeding-message' });

    expect(events[1]?.tags?.seeded_tag).toBeUndefined();
    expect(events[1]?.user).toBeUndefined();
  });

  // The only scope that all later invocations share is the default isolation scope of the isolate, so
  // data set in the constructor stays in the constructor's own scope.
  it.each([
    [undefined, true],
    [false, false],
  ])('with cacheClient: %s, has a client in the constructor: %s', (cacheClient, hasClient) => {
    let constructorClient: unknown;
    const testClass = class {
      constructor() {
        constructorClient = SentryCore.getClient();
      }
    };
    Reflect.construct(
      instrumentDurableObjectWithSentry(
        () => ({ dsn: 'https://public@dsn.ingest.sentry.io/1337', cacheClient }),
        testClass as any,
      ),
      [{ waitUntil: vi.fn() }, {}],
    );

    expect(constructorClient !== undefined).toBe(hasClient);
  });

  it('constructs and runs handlers without Sentry when the SDK setup throws', async () => {
    let alarmClient: unknown = 'alarm did not run';
    const testClass = class {
      alarm() {
        alarmClient = SentryCore.getClient();
      }
    };
    const obj = Reflect.construct(
      instrumentDurableObjectWithSentry(
        () => ({
          dsn: 'https://public@dsn.ingest.sentry.io/1337',
          integrations: [
            {
              name: 'ThrowingIntegration',
              setup() {
                throw new Error('setup failed');
              },
            },
          ],
        }),
        testClass as any,
      ),
      [{ waitUntil: vi.fn() }, {}],
    );

    await obj.alarm();

    expect(alarmClient).toBeUndefined();
  });

  it('does not apply scope data set in the constructor to later invocations', async () => {
    const events: Event[] = [];
    const waits: Promise<unknown>[] = [];
    const mockContext = {
      waitUntil: vi.fn((promise: Promise<unknown>) => {
        waits.push(promise);
      }),
    } as any;

    const testClass = class {
      constructor() {
        SentryCore.setTag('constructor_tag', 'from-constructor');
        SentryCore.setUser({ id: 'user-from-constructor' });
      }

      alarm() {
        SentryCore.captureMessage('alarm');
      }

      rpcMethod() {
        SentryCore.captureMessage('rpc');
      }
    };
    const obj = Reflect.construct(
      instrumentDurableObjectWithSentry(
        () => ({
          dsn: 'https://public@dsn.ingest.sentry.io/1337',
          beforeSend(event: Event) {
            events.push(event);
            return null;
          },
        }),
        testClass as any,
      ),
      [mockContext, {} as any],
    );

    await obj.alarm();
    obj.rpcMethod();
    await Promise.all(waits);

    expect(events.map(event => event.message)).toEqual(['alarm', 'rpc']);
    expect(events.map(event => event.tags?.constructor_tag)).toEqual([undefined, undefined]);
    expect(events.map(event => event.user)).toEqual([undefined, undefined]);
  });

  it('Built-in durable object methods are always instrumented', () => {
    const testClass = class {
      fetch() {}

      alarm() {}

      webSocketMessage() {}

      webSocketClose() {}

      webSocketError() {}
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, []);

    // Built-in DO methods are always instrumented
    for (const method_name of ['fetch', 'alarm', 'webSocketMessage', 'webSocketClose', 'webSocketError']) {
      expect(getInstrumented((obj as any)[method_name]), `Method ${method_name} is instrumented`).toBeTruthy();
    }
  });

  it.each(['webSocketMessage', 'webSocketClose', 'webSocketError'])('%s creates a websocket span', async methodName => {
    const startSpanSpy = vi.spyOn(SentryCore, 'startSpan');
    const testClass = class {
      webSocketMessage() {}

      webSocketClose() {}

      webSocketError() {}
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, [{ waitUntil: vi.fn() }, {}]);

    await (obj as any)[methodName]();

    expect(startSpanSpy).toHaveBeenCalledWith(
      {
        name: methodName,
        attributes: {
          'sentry.op': 'websocket',
          'sentry.origin': 'auto.faas.cloudflare.durable_object',
        },
      },
      expect.any(Function),
    );
  });

  it('Built-in durable object methods are own properties and not wrapped as RPC', () => {
    const testClass = class {
      fetch() {
        return new Response('fetch');
      }

      alarm() {}

      rpcMethod() {
        return 'rpc';
      }
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, []);

    // Built-in DO methods are set as own properties (not on prototype)
    // This ensures they are not wrapped as RPC methods by the Proxy
    expect(Object.prototype.hasOwnProperty.call(obj, 'fetch')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(obj, 'alarm')).toBe(true);

    // RPC methods remain on the prototype
    expect(Object.prototype.hasOwnProperty.call(obj, 'rpcMethod')).toBe(false);

    // All methods should still work correctly
    expect(obj.rpcMethod()).toBe('rpc');
  });

  it('preserves constructor identity', () => {
    const testClass = class MyDO {
      rpcMethod() {
        return 'result';
      }
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, []);

    // constructor must remain the original class reference for identity/type checks
    expect(obj.constructor).toBe(testClass);
  });

  it('honors newTarget so that subclasses of the instrumented class keep their prototype', () => {
    const testClass = class {
      fetch() {
        return new Response('fetch');
      }

      alarm() {}
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);

    // Dev tooling such as wrangler or `@cloudflare/vitest-pool-workers` subclasses the exported
    // (instrumented) class, so the construct trap is invoked with the subclass as `newTarget`.
    class Subclass extends instrumented {
      subclassMethod() {
        return 'subclass-result';
      }
    }

    const obj = Reflect.construct(Subclass, []);

    // The subclass prototype must be preserved
    expect(obj).toBeInstanceOf(Subclass);
    expect(obj.subclassMethod()).toBe('subclass-result');

    // Built-in DO methods are still instrumented
    expect(getInstrumented(obj.fetch)).toBeTruthy();
    expect(getInstrumented(obj.alarm)).toBeTruthy();
  });

  // A receiver has no propagation option to switch on: it continues an incoming trace whenever
  // one arrives, so its RPC methods are always instrumented.
  it('Instruments RPC methods without any propagation option', () => {
    const testClass = class {
      rpcMethod() {
        return 'result';
      }
    };
    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, []);

    expect(getInstrumented(obj.rpcMethod)).toBeTruthy();
    expect(obj.rpcMethod()).toBe('result');
  });

  it('skips non-configurable prototype methods instead of failing construction', () => {
    const testClass = class {
      sealedMethod() {
        return 'sealed-result';
      }

      rpcMethod() {
        return 'rpc-result';
      }
    };
    Object.defineProperty(testClass.prototype, 'sealedMethod', {
      value: testClass.prototype.sealedMethod,
      writable: false,
      enumerable: false,
      configurable: false,
    });
    const originalSealedMethod = testClass.prototype.sealedMethod;

    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);

    let obj: any;
    expect(() => {
      obj = Reflect.construct(instrumented, []);
    }).not.toThrow();

    // The non-configurable method keeps its original (unwrapped) implementation
    expect(testClass.prototype.sealedMethod).toBe(originalSealedMethod);
    expect(obj.sealedMethod()).toBe('sealed-result');

    // Other methods on the same prototype are still wrapped
    expect(getInstrumented(obj.rpcMethod)).toBeTruthy();
    expect(obj.rpcMethod()).toBe('rpc-result');
  });

  it('instruments built-in handlers installed as read-only own properties', () => {
    // Shape installed by `agents` >= 0.22: `defineProperty` without `writable`, so the handlers
    // are read-only and a plain assignment would throw in strict mode.
    const testClass = class {
      constructor() {
        for (const name of ['fetch', 'alarm', 'webSocketMessage', 'webSocketClose', 'webSocketError']) {
          Object.defineProperty(this, name, {
            value: () => name,
            configurable: true,
          });
        }
      }
    };

    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);

    let obj: any;
    expect(() => {
      obj = Reflect.construct(instrumented, [{ waitUntil: vi.fn() }, {}]);
    }).not.toThrow();

    for (const name of ['fetch', 'alarm', 'webSocketMessage', 'webSocketClose', 'webSocketError']) {
      expect(getInstrumented(obj[name]), `Handler ${name} is instrumented`).toBeTruthy();
    }

    expect(obj.webSocketMessage()).toBe('webSocketMessage');
  });

  it('leaves sealed own-property handlers untouched instead of failing construction', () => {
    const originalHandler = (): string => 'sealed-result';
    const testClass = class {
      constructor() {
        Object.defineProperty(this, 'webSocketMessage', {
          value: originalHandler,
          writable: false,
          configurable: false,
        });
      }
    };

    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);

    let obj: any;
    expect(() => {
      obj = Reflect.construct(instrumented, [{ waitUntil: vi.fn() }, {}]);
    }).not.toThrow();

    expect(obj.webSocketMessage).toBe(originalHandler);
    expect(obj.webSocketMessage()).toBe('sealed-result');
  });

  it('does not wrap Object.prototype methods as RPC methods', () => {
    const testClass = class {
      rpcMethod() {
        return 'rpc-result';
      }
    };
    // Capture the original before construction wraps the prototype
    const originalRpcMethod = testClass.prototype.rpcMethod;

    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    const obj = Reflect.construct(instrumented, []);

    // Object.prototype methods should NOT be wrapped with Sentry tracing.
    expect(obj.toString()).toBe('[object Object]');
    expect(obj.hasOwnProperty('rpcMethod')).toBe(false); // It's on prototype, not own
    // The instance is not proxied, so valueOf returns the instance itself
    expect(obj.valueOf()).toBe(obj);

    // Meanwhile, actual RPC methods SHOULD be wrapped on the prototype
    expect(obj.rpcMethod).not.toBe(originalRpcMethod);
    expect(obj.rpcMethod()).toBe('rpc-result');
  });

  // Frameworks that dispatch methods themselves (the `agents` `@callable()` registry, for example)
  // install their own function during construction and resolve the dispatch through that exact
  // function instance. Replacing it makes the framework no longer recognize the method, so those
  // methods must keep the function the framework installed.
  describe('framework-managed methods', () => {
    it('does not wrap methods a framework replaced during construction, but wraps the rest', () => {
      const frameworkDispatch = new WeakSet<object>();

      class FrameworkLike {
        constructor() {
          const original = FrameworkLike.prototype.greet;

          if (!frameworkDispatch.has(original)) {
            const dispatched = function (this: FrameworkLike, name: string): string {
              return original.call(this, name);
            };
            frameworkDispatch.add(dispatched);
            FrameworkLike.prototype.greet = dispatched;
          }
        }

        greet(name: string): string {
          return `Hello, ${name}!`;
        }

        fetchData(): string {
          return 'data';
        }
      }

      const originalFetchData = FrameworkLike.prototype.fetchData;

      const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), FrameworkLike as any);
      const obj = Reflect.construct(instrumented, []) as FrameworkLike;

      // Left as the framework installed it, so its identity-keyed dispatch keeps resolving
      expect(frameworkDispatch.has(FrameworkLike.prototype.greet)).toBe(true);
      expect(obj.greet('World')).toBe('Hello, World!');

      // Every other RPC method is still wrapped on the prototype
      expect(FrameworkLike.prototype.fetchData).not.toBe(originalFetchData);
      expect(obj.fetchData()).toBe('data');
    });

    it('keeps excluding a framework-managed method for instances constructed later', () => {
      const frameworkDispatch = new WeakSet<object>();

      class FrameworkLike {
        constructor() {
          const original = FrameworkLike.prototype.greet;

          // Frameworks typically install their dispatch once, for the first instance
          if (!frameworkDispatch.has(original)) {
            const dispatched = function (this: FrameworkLike, name: string): string {
              return original.call(this, name);
            };
            frameworkDispatch.add(dispatched);
            FrameworkLike.prototype.greet = dispatched;
          }
        }

        greet(name: string): string {
          return `Hello, ${name}!`;
        }
      }

      const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), FrameworkLike as any);

      Reflect.construct(instrumented, []);
      const second = Reflect.construct(instrumented, []) as FrameworkLike;

      expect(frameworkDispatch.has(FrameworkLike.prototype.greet)).toBe(true);
      expect(second.greet('World')).toBe('Hello, World!');
    });

    // The `agents` SDK wraps `@callable()` methods before storage initialization, which can throw
    // (at a storage quota limit, for example). The retry must still see the framework's wrapper as managed.
    it('keeps excluding a framework-managed method when the first construction throws', () => {
      const frameworkDispatch = new WeakSet<object>();
      let failConstruction = true;

      class FrameworkLike {
        constructor() {
          const original = FrameworkLike.prototype.greet;

          if (!frameworkDispatch.has(original)) {
            const dispatched = function (this: FrameworkLike, name: string): string {
              return original.call(this, name);
            };
            frameworkDispatch.add(dispatched);
            FrameworkLike.prototype.greet = dispatched;
          }

          if (failConstruction) {
            throw new Error('storage initialization failed');
          }
        }

        greet(name: string): string {
          return `Hello, ${name}!`;
        }
      }

      const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), FrameworkLike as any);

      expect(() => Reflect.construct(instrumented, [])).toThrow('storage initialization failed');

      failConstruction = false;
      const obj = Reflect.construct(instrumented, []) as FrameworkLike;

      expect(frameworkDispatch.has(FrameworkLike.prototype.greet)).toBe(true);
      expect(obj.greet('World')).toBe('Hello, World!');
    });

    // Regression for #26673. The `agents` SDK replaces the Agent's own methods during construction,
    // so they are wrapped for RPC before it does. A base `Agent` method that such a method calls must
    // not look like a new incoming RPC call.
    describe('Agent methods', () => {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

      function createAgent() {
        const agentWrappers = new WeakSet<object>();
        const callables = new WeakSet<object>();
        const asyncMethods = new Set<string>();

        // Mirrors `Agent._autoWrapCustomMethods` and `Agent._isCallable` from `agents`
        class AgentLike {
          constructor() {
            this._autoWrapCustomMethods();
          }

          _autoWrapCustomMethods(): void {
            const prototype = (this.constructor as { prototype: Record<string, unknown> }).prototype;

            for (const name of Object.getOwnPropertyNames(MyAgent.prototype)) {
              const method = (MyAgent.prototype as unknown as Record<string, unknown>)[name];

              if (name === 'constructor' || typeof method !== 'function' || agentWrappers.has(method)) {
                continue;
              }

              if (method instanceof AsyncFunction) {
                asyncMethods.add(name);
              }

              const wrapped = function (this: unknown, ...args: unknown[]): unknown {
                return method.apply(this, args);
              };
              agentWrappers.add(wrapped);
              if (callables.has(method)) {
                callables.add(wrapped);
              }
              prototype[name] = wrapped;
            }
          }

          _isCallable(name: string): boolean {
            return callables.has((this as unknown as Record<string, object>)[name]!);
          }

          async keepAliveWhile(callback: () => Promise<void>): Promise<void> {
            return callback();
          }
        }

        class MyAgent extends AgentLike {
          async proxy(): Promise<string> {
            return this.keepAliveWhile(async () => {
              throw new Error('aborted');
            }).then(
              () => 'done',
              () => 'handled',
            );
          }

          async greet(): Promise<string> {
            return 'hello';
          }
        }
        callables.add(MyAgent.prototype.greet);

        const instrumented = instrumentAgentWithSentry(vi.fn().mockReturnValue({}), MyAgent as any);
        const obj = Reflect.construct(instrumented, [{ waitUntil: vi.fn() }, {}]) as MyAgent;

        return { obj, prototype: Object.getPrototypeOf(obj), asyncMethods };
      }

      it('does not capture an error that an Agent method handles from an inherited base method', async () => {
        const captureExceptionSpy = vi.spyOn(SentryCore, 'captureException');
        const { obj, prototype } = createAgent();

        await expect(Reflect.apply(prototype.proxy, obj, [])).resolves.toBe('handled');
        expect(captureExceptionSpy).not.toHaveBeenCalled();

        // The base method itself is still instrumented for external RPC calls
        await expect(
          Reflect.apply(prototype.keepAliveWhile, obj, [
            async () => {
              throw new Error('external');
            },
          ]),
        ).rejects.toThrow('external');
        expect(captureExceptionSpy).toHaveBeenCalledWith(
          expect.objectContaining({ message: 'external' }),
          expect.anything(),
        );
      });

      it('keeps what the Agent relies on: async methods and the `@callable()` registry', () => {
        const { obj, asyncMethods } = createAgent();

        expect(asyncMethods).toEqual(new Set(['proxy', 'greet']));
        expect((obj as any)._isCallable('greet')).toBe(true);
      });
    });
  });

  // The wrapper replaces a method on a class the user owns, so it has to keep the parts of the
  // function that are observable from the outside.
  it('preserves the name and arity of the methods it wraps', () => {
    const testClass = class {
      rpcMethod(_a: string, _b: number): string {
        return 'rpc-result';
      }
    };

    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    Reflect.construct(instrumented, []);

    expect(testClass.prototype.rpcMethod.name).toBe('rpcMethod');
    expect(testClass.prototype.rpcMethod.length).toBe(2);
  });

  // The runtime rejects these before any property lookup (`isReservedName` in workerd's
  // `worker-rpc.c++`), so wrapping them would mutate the user's class for no tracing.
  it('leaves methods the runtime never dispatches over RPC untouched', () => {
    const testClass = class {
      connect(): string {
        return 'connect';
      }
      dup(): string {
        return 'dup';
      }
      webSocketClose(): string {
        return 'closed';
      }
      rpcMethod(): string {
        return 'rpc-result';
      }
    };

    const originals = {
      connect: testClass.prototype.connect,
      dup: testClass.prototype.dup,
      webSocketClose: testClass.prototype.webSocketClose,
      rpcMethod: testClass.prototype.rpcMethod,
    };

    const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), testClass as any);
    Reflect.construct(instrumented, []);

    expect(testClass.prototype.connect).toBe(originals.connect);
    expect(testClass.prototype.dup).toBe(originals.dup);
    expect(testClass.prototype.webSocketClose).toBe(originals.webSocketClose);

    // A regular RPC method is still wrapped
    expect(testClass.prototype.rpcMethod).not.toBe(originals.rpcMethod);
  });

  // Regression for #23040 — workerd's native RPC dispatch (Durable Object facets, the Agents
  // SDK bootstrap calling `setName()` via `getAgentByName`/`subAgent`) resolves the method on
  // the prototype and invokes it with the stored Durable Object instance as the receiver. When
  // the instrumented constructor returned a Proxy of the instance, native private field access
  // failed because a Proxy never carries the target's private brand.
  describe('native private fields', () => {
    it('invokes prototype RPC methods with the instance as receiver so native private fields work', () => {
      class PartyServerLike {
        #name?: string;

        setName(name: string): void {
          this.#name = name;
        }

        getName(): string | undefined {
          return this.#name;
        }
      }

      const instrumented = instrumentAgentWithSentry(vi.fn().mockReturnValue({}), PartyServerLike as any);
      const obj = Reflect.construct(instrumented, []) as PartyServerLike;

      // This is how native RPC invokes the method: resolved on the prototype, called with the
      // instance as `this` — not fetched through a property access on the instance.
      const prototypeSetName = Object.getPrototypeOf(obj).setName as PartyServerLike['setName'];
      expect(() => Reflect.apply(prototypeSetName, obj, ['agent-1'])).not.toThrow();
      expect(obj.getName()).toBe('agent-1');
    });

    it('preserves the instance receiver on the traced RPC path so native private fields work', () => {
      const startSpanSpy = vi.spyOn(SentryCore, 'startSpan').mockImplementation((_, callback) => callback({} as any));
      vi.spyOn(SentryCore, 'getClient').mockReturnValue(undefined);

      class WithSecret {
        #secret = 42;

        getSecret(): number {
          return this.#secret;
        }
      }

      const instrumented = instrumentDurableObjectWithSentry(vi.fn().mockReturnValue({}), WithSecret as any);
      const obj = Reflect.construct(instrumented, []) as WithSecret;

      const rpcMeta = {
        __sentry_rpc_meta__: {
          'sentry-trace': 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-1',
          baggage: '',
        },
      };

      const prototypeGetSecret = Object.getPrototypeOf(obj).getSecret as WithSecret['getSecret'];
      expect(Reflect.apply(prototypeGetSecret, obj, [rpcMeta])).toBe(42);
      expect(startSpanSpy).toHaveBeenCalled();
    });
  });

  // Callers only attach RPC metadata when they are instrumented, have an active trace and got the
  // stub from an instrumented binding, so a Durable Object regularly serves calls without it.
  describe('RPC calls without trace metadata', () => {
    const DSN = 'https://public@dsn.ingest.sentry.io/1337';
    const TRACE_ID = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

    function setup<C extends new (...args: any[]) => any>(testClass: C) {
      const events: Event[] = [];
      const transactions: Event[] = [];
      const metricNames: string[] = [];
      const waits: Promise<unknown>[] = [];
      const waitUntil = vi.fn((promise: Promise<unknown>) => {
        waits.push(promise);
      });
      // Like workerd, runs the callback after the constructor returns, in the async context of the caller.
      const blockConcurrencyWhile = (callback: () => Promise<unknown>): Promise<unknown> =>
        Promise.resolve().then(callback);

      const instrumented = instrumentDurableObjectWithSentry(
        () => ({
          dsn: DSN,
          tracesSampleRate: 1,
          traceLifecycle: 'static',
          beforeSend(event: Event) {
            events.push(event);
            return null;
          },
          beforeSendTransaction(event: Event) {
            transactions.push(event);
            return null;
          },
          beforeSendMetric(metric: { name: string }) {
            metricNames.push(metric.name);
            return null;
          },
        }),
        testClass as any,
      );
      const obj = Reflect.construct(instrumented, [{ waitUntil, blockConcurrencyWhile }, {}]) as InstanceType<C>;
      const settle = async (): Promise<void> => {
        while (waits.length) {
          await Promise.all(waits.splice(0));
        }
      };

      return { obj, events, transactions, metricNames, waitUntil, settle };
    }

    it('captures errors and metrics', async () => {
      const { obj, events, metricNames, settle } = setup(
        class {
          async rpcMethod(): Promise<never> {
            SentryCore.metrics.count('do.rpc_called', 1);
            throw new Error('RPC failed');
          }
        },
      );

      await expect(obj.rpcMethod()).rejects.toThrow('RPC failed');
      await settle();

      expect(metricNames).toEqual(['do.rpc_called']);
      expect(events).toHaveLength(1);
      expect(events[0]?.exception?.values?.[0]?.value).toBe('RPC failed');
      expect(events[0]?.exception?.values?.[0]?.mechanism).toEqual({
        type: 'auto.faas.cloudflare.durable_object',
        handled: false,
      });
    });

    it('does not create a span', async () => {
      const { obj, transactions, settle } = setup(
        class {
          rpcMethod(): string {
            return 'result';
          }
        },
      );

      expect(obj.rpcMethod()).toBe('result');
      await settle();

      expect(transactions).toHaveLength(0);
    });

    // One Durable Object instance serves overlapping calls, so each call needs its own scope.
    it('gives overlapping calls separate traces and keeps the events of both', async () => {
      let release!: () => void;
      const gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const { obj, events, settle } = setup(
        class {
          async rpcMethod(label: string): Promise<void> {
            await gate;
            SentryCore.captureMessage(label);
          }
        },
      );

      const first = obj.rpcMethod('first');
      const second = obj.rpcMethod('second');
      release();
      await Promise.all([first, second]);
      await settle();

      expect(events.map(event => event.message).sort()).toEqual(['first', 'second']);
      expect(events[0]?.contexts?.trace?.trace_id).toEqual(expect.any(String));
      expect(events[0]?.contexts?.trace?.trace_id).not.toBe(events[1]?.contexts?.trace?.trace_id);
    });

    it('does not instrument calls the instance makes to its own methods', async () => {
      const { obj, events, waitUntil, settle } = setup(
        class {
          async rpcMethod(): Promise<string> {
            return this.helper();
          }

          async helper(): Promise<string> {
            SentryCore.captureMessage('from helper');
            return 'helper-result';
          }
        },
      );

      await expect(obj.rpcMethod()).resolves.toBe('helper-result');
      await settle();

      expect(events.map(event => event.message)).toEqual(['from helper']);
      expect(waitUntil).toHaveBeenCalledOnce();
    });

    it('does not instrument calls from a blockConcurrencyWhile callback the constructor started', async () => {
      const { obj, events, waitUntil, settle } = setup(
        class {
          failure?: Error;
          initialized: Promise<void>;

          constructor(ctx: { blockConcurrencyWhile(callback: () => Promise<void>): Promise<void> }) {
            this.initialized = ctx.blockConcurrencyWhile(async () => {
              try {
                this.init();
              } catch (error) {
                this.failure = error as Error;
              }
            });
          }

          init(): void {
            throw new Error('Init failed');
          }

          async ping(): Promise<string> {
            const status = this.failure ? 'degraded' : 'ok';
            SentryCore.captureMessage(`ping: ${status}`);
            return status;
          }
        },
      );

      await obj.initialized;
      await expect(obj.ping()).resolves.toBe('degraded');
      await settle();

      expect(events.map(event => event.message)).toEqual(['ping: degraded']);
      expect(waitUntil).toHaveBeenCalledOnce();
    });

    it('continues the caller trace when the call carries trace metadata', async () => {
      const { obj, events, transactions, settle } = setup(
        class {
          async rpcMethod(arg: string): Promise<string> {
            SentryCore.captureMessage('traced');
            return arg;
          }
        },
      );

      const result = await obj.rpcMethod('arg', {
        __sentry_rpc_meta__: { 'sentry-trace': `${TRACE_ID}-bbbbbbbbbbbbbbbb-1`, baggage: '' },
      });
      await settle();

      expect(result).toBe('arg');
      expect(events[0]?.contexts?.trace?.trace_id).toBe(TRACE_ID);
      expect(transactions).toHaveLength(1);
      expect(transactions[0]?.transaction).toBe('rpcMethod');
      expect(transactions[0]?.contexts?.trace?.trace_id).toBe(TRACE_ID);
    });
  });

  it('flush performs after all waitUntil promises are finished', async () => {
    // Spy on Client.prototype.flush and mock it to resolve immediately to avoid timeout issues with fake timers
    const flush = vi.spyOn(SentryCore.Client.prototype, 'flush').mockResolvedValue(true);
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });

    // Measure delta instead of absolute call count to avoid interference from parallel tests.
    // Since we spy on the prototype, other tests running in parallel may also call flush.
    // By measuring before/after, we only verify that THIS test triggered exactly one flush call.
    const before = flush.mock.calls.length;

    const waitUntil = vi.fn();
    const testClass = vi.fn(function (context) {
      return {
        fetch: () => {
          context.waitUntil(new Promise(res => setTimeout(res)));
          return new Response('test');
        },
      };
    });
    const instrumented = instrumentDurableObjectWithSentry(vi.fn(), testClass as any);
    const context = {
      waitUntil,
    } as unknown as ExecutionContext;
    const dObject: any = Reflect.construct(instrumented, [context, {} as any]);

    // Call fetch (don't await yet)
    const responsePromise = dObject.fetch(new Request('https://example.com'));

    // Advance past classification timeout and get response
    vi.advanceTimersByTime(30);
    const response = await responsePromise;

    // Consume response (triggers span end for buffered responses)
    await response.text();

    // The flush should now be queued in waitUntil
    expect(waitUntil).toHaveBeenCalled();

    // Advance to trigger the setTimeout in the handler's waitUntil
    vi.advanceTimersToNextTimer();
    await Promise.all(waitUntil.mock.calls.map(([p]) => p));

    const after = flush.mock.calls.length;
    const delta = after - before;

    // Verify that exactly one flush call was made during this test
    expect(delta).toBe(1);
  });

  // The wrappers mark what they return, so the guard the Vite auto-instrumentation emits can
  // recognize a hand-wrapped class and hand it back instead of nesting a second wrapper.
  it('marks returned classes so auto-instrumentation does not wrap them again', () => {
    const optionsCallback = vi.fn().mockReturnValue({});
    for (const wrap of [instrumentDurableObjectWithSentry, instrumentAgentWithSentry]) {
      const HandWrapped = wrap(optionsCallback, class {} as any);
      expect(_INTERNAL_wrapUnlessInstrumented(wrap as any, optionsCallback, HandWrapped)).toBe(HandWrapped);
    }
  });
});
