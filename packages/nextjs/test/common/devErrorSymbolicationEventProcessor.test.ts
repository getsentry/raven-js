import type * as SentryCore from '@sentry/core';
import type { Event, EventHint, SpanJSON } from '@sentry/core';
import type * as SentryCoreServer from '@sentry/core/server';
import { GLOBAL_OBJ } from '@sentry/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { devErrorSymbolicationEventProcessor } from '../../src/common/devErrorSymbolicationEventProcessor';
import { URL_FULL } from '@sentry/conventions/attributes';

vi.mock('@sentry/core', async () => {
  const actual = await vi.importActual<typeof SentryCore>('@sentry/core');
  const { nodeStackLineParser } = await vi.importActual<typeof SentryCoreServer>('@sentry/core/server');
  const stackParser = actual.createStackParser(nodeStackLineParser());
  return {
    ...actual,
    debug: {
      error: vi.fn(),
    },
    getClient: () => ({ getOptions: () => ({ stackParser }) }),
    suppressTracing: vi.fn(fn => fn()),
  };
});

global.fetch = vi.fn();

describe('devErrorSymbolicationEventProcessor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (GLOBAL_OBJ as any)._sentryNextJsVersion;
    delete (GLOBAL_OBJ as any)._sentryBasePath;
    delete process.env.PORT;
    delete process.env.__NEXT_DIST_DIR;
  });

  describe('Next.js version handling', () => {
    it('should return event early when _sentryNextJsVersion is undefined', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const mockHint: EventHint = {
        originalException: new Error('test error'),
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = undefined;

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result).toBe(mockEvent);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('should return event early when _sentryNextJsVersion is null', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const mockHint: EventHint = {
        originalException: new Error('test error'),
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = null;

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result).toBe(mockEvent);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('should return event early when _sentryNextJsVersion is empty string', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const mockHint: EventHint = {
        originalException: new Error('test error'),
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '';

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result).toBe(mockEvent);
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe('error handling', () => {
    it('should return original event when no originalException in hint', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const mockHint: EventHint = {};

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '14.1.0';

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result).toBe(mockEvent);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('should return original event when originalException is not an Error', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const mockHint: EventHint = {
        originalException: 'string error',
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '14.1.0';

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result).toBe(mockEvent);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('should return original event when Error has no stack', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const errorWithoutStack = new Error('test error');
      delete errorWithoutStack.stack;

      const mockHint: EventHint = {
        originalException: errorWithoutStack,
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '14.1.0';

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result).toBe(mockEvent);
      expect(fetch).not.toHaveBeenCalled();
    });
  });

  describe('transaction span filtering', () => {
    it('should filter out spans with __nextjs_original-stack-frame URLs', async () => {
      const mockEvent: Event = {
        type: 'transaction',
        spans: [
          {
            data: {
              [URL_FULL]: 'http://localhost:3000/__nextjs_original-stack-frame?file=test.js',
            },
          },
          {
            data: {
              [URL_FULL]: 'http://localhost:3000/__nextjs_original-stack-frames',
            },
          },
          {
            data: {
              [URL_FULL]: 'http://localhost:3000/api/users',
            },
          },
          {
            data: {
              'other.attribute': 'value',
            },
          },
        ] as unknown as SpanJSON[], // :^)
      };

      const mockHint: EventHint = {};

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result?.spans).toHaveLength(2);
      expect(result?.spans?.[0]?.data?.[URL_FULL]).toBe('http://localhost:3000/api/users');
      expect(result?.spans?.[1]?.data?.['other.attribute']).toBe('value');
    });

    it('should preserve spans without url.full attribute', async () => {
      const mockEvent: Event = {
        type: 'transaction',
        spans: [
          {
            data: {
              'other.attribute': 'value',
            },
          },
        ] as unknown as SpanJSON[],
      };

      const mockHint: EventHint = {};

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result?.spans).toHaveLength(1);
      expect(result?.spans?.[0]?.data?.['other.attribute']).toBe('value');
    });

    it('should handle spans with non-string url.full attribute', async () => {
      const mockEvent: Event = {
        type: 'transaction',
        spans: [
          {
            data: {
              [URL_FULL]: 123, // non-string
            },
          },
        ] as unknown as SpanJSON[],
      };

      const mockHint: EventHint = {};

      const result = await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(result?.spans).toHaveLength(1);
    });
  });

  describe('dev server URL construction', () => {
    it('should use default port 3000 when PORT env variable is not set (Next.js < 15.2)', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'webpack-internal:///./test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const testError = new Error('test error');
      testError.stack = 'Error: test error\n    at webpack-internal:///./test.js:1:1';

      const mockHint: EventHint = {
        originalException: testError,
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '14.1.0';

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          originalStackFrame: { file: './test.js', lineNumber: 1, column: 1, methodName: 'testMethod' },
          originalCodeFrame: '> 1 | test code',
        }),
      } as any);

      await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('http://localhost:3000/__nextjs_original-stack-frame'),
        expect.any(Object),
      );
    });

    it('should use PORT env variable when set (Next.js < 15.2)', async () => {
      process.env.PORT = '4000';

      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'webpack-internal:///./test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const testError = new Error('test error');
      testError.stack = 'Error: test error\n    at webpack-internal:///./test.js:1:1';

      const mockHint: EventHint = {
        originalException: testError,
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '14.1.0';

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          originalStackFrame: { file: './test.js', lineNumber: 1, column: 1, methodName: 'testMethod' },
          originalCodeFrame: '> 1 | test code',
        }),
      } as any);

      await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('http://localhost:4000/__nextjs_original-stack-frame'),
        expect.any(Object),
      );
    });

    it('should use default port 3000 when PORT env variable is not set (Next.js >= 15.2)', async () => {
      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'file:///test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const testError = new Error('test error');
      testError.stack = 'Error: test error\n    at file:///test.js:1:1';

      const mockHint: EventHint = {
        originalException: testError,
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '15.2.0';

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          {
            value: {
              originalStackFrame: { file: './test.js', lineNumber: 1, column: 1, methodName: 'testMethod' },
              originalCodeFrame: '> 1 | test code',
            },
          },
        ],
      } as any);

      await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('http://localhost:3000/__nextjs_original-stack-frames'),
        expect.any(Object),
      );
    });

    it('should use PORT env variable when set (Next.js >= 15.2)', async () => {
      process.env.PORT = '4000';

      const mockEvent: Event = {
        exception: {
          values: [
            {
              stacktrace: {
                frames: [{ filename: 'file:///test.js', lineno: 1 }],
              },
            },
          ],
        },
      };

      const testError = new Error('test error');
      testError.stack = 'Error: test error\n    at file:///test.js:1:1';

      const mockHint: EventHint = {
        originalException: testError,
      };

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '15.2.0';

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          {
            value: {
              originalStackFrame: { file: './test.js', lineNumber: 1, column: 1, methodName: 'testMethod' },
              originalCodeFrame: '> 1 | test code',
            },
          },
        ],
      } as any);

      await devErrorSymbolicationEventProcessor(mockEvent, mockHint);

      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('http://localhost:4000/__nextjs_original-stack-frames'),
        expect.any(Object),
      );
    });
  });
  describe('client frame files (Next.js >= 15.2)', () => {
    async function symbolicate(file: string): Promise<void> {
      const testError = new Error('test error');
      testError.stack = `Error: test error\n    at onClick (${file}:15:19)`;

      (GLOBAL_OBJ as any)._sentryNextJsVersion = '16.0.0';

      vi.mocked(fetch).mockResolvedValueOnce({ ok: true, status: 200, json: async () => [] } as any);

      await devErrorSymbolicationEventProcessor(
        { exception: { values: [{ stacktrace: { frames: [{ filename: file }] } }] } },
        { originalException: testError },
      );
    }

    function expectRequestedFile(file: string): void {
      expect(fetch).toHaveBeenCalledWith(
        'http://localhost:3000/__nextjs_original-stack-frames',
        expect.objectContaining({ body: expect.stringContaining(`"file":${JSON.stringify(file)}`) }),
      );
    }

    it('rewrites Next.js static chunk URLs to file URLs in the dist directory', async () => {
      process.env.__NEXT_DIST_DIR = '/project/.next/dev';

      await symbolicate('http://localhost:3000/_next/static/chunks/_0n_lkz6umv3eh._.js');

      expectRequestedFile('file:///project/.next/dev/static/chunks/_0n_lkz6umv3eh._.js');
    });

    it('rewrites static chunk URLs behind a base path', async () => {
      process.env.__NEXT_DIST_DIR = 'C:\\project\\.next\\dev\\';

      await symbolicate('http://localhost:3000/docs/_next/static/chunks/app.js');

      expectRequestedFile('file://C:/project/.next/dev/static/chunks/app.js');
    });

    it.each(['webpack-internal:///(app-pages-browser)/./components/Button.tsx', 'file:///project/app/page.tsx'])(
      'leaves %s unchanged',
      async file => {
        process.env.__NEXT_DIST_DIR = '/project/.next/dev';

        await symbolicate(file);

        expectRequestedFile(file);
      },
    );

    it('leaves URLs unchanged without a dist directory', async () => {
      const file = 'http://localhost:3000/_next/static/chunks/_0n_lkz6umv3eh._.js';

      await symbolicate(file);

      expectRequestedFile(file);
    });
  });

  describe('frame matching', () => {
    const resolvedFrame = (methodName: string, lineNumber: number) => ({
      value: {
        originalStackFrame: { file: `./app/${methodName}.ts`, lineNumber, column: 1, methodName },
        originalCodeFrame: `> ${lineNumber} | ${methodName}();`,
      },
    });

    function errorWithStack(...frameLines: string[]): Error {
      const error = new Error('test error');
      error.stack = ['Error: test error', ...frameLines.map(line => `    at ${line}`)].join('\n');
      return error;
    }

    it('applies each resolved frame to the event frame it was parsed from and leaves unresolved frames as they are', async () => {
      (GLOBAL_OBJ as any)._sentryNextJsVersion = '16.0.0';

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [
          resolvedFrame('outer', 10),
          { status: 'rejected', reason: 'Failed to create original stack frame' },
          resolvedFrame('inner', 2),
        ],
      } as any);

      const result = await devErrorSymbolicationEventProcessor(
        {
          exception: {
            values: [
              {
                stacktrace: {
                  frames: [{ filename: 'app:///outer.js' }, { filename: 'index 0' }, { filename: 'app:///inner.js' }],
                },
              },
            ],
          },
        },
        {
          originalException: errorWithStack(
            'inner (file:///project/app/inner.ts:2:3)',
            'async Promise.all (index 0)',
            'outer (file:///project/app/outer.ts:10:5)',
          ),
        },
      );

      expect(result?.exception?.values?.[0]?.stacktrace?.frames).toEqual([
        expect.objectContaining({ filename: './app/outer.ts', function: 'outer', context_line: ' outer();' }),
        { filename: 'index 0', in_app: false, platform: undefined },
        expect.objectContaining({ filename: './app/inner.ts', function: 'inner', context_line: ' inner();' }),
      ]);
    });

    it("symbolicates the original exception's frames, not those of its cause", async () => {
      (GLOBAL_OBJ as any)._sentryNextJsVersion = '16.0.0';

      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [resolvedFrame('outer', 10), resolvedFrame('inner', 2)],
      } as any);

      const causeFrames = [{ filename: 'app:///cause.js' }];
      const result = await devErrorSymbolicationEventProcessor(
        {
          exception: {
            values: [
              { stacktrace: { frames: causeFrames } },
              { stacktrace: { frames: [{ filename: 'app:///outer.js' }, { filename: 'app:///inner.js' }] } },
            ],
          },
        },
        {
          originalException: errorWithStack(
            'inner (file:///project/app/inner.ts:2:3)',
            'outer (file:///project/app/outer.ts:10:5)',
          ),
        },
      );

      expect(result?.exception?.values?.[0]?.stacktrace?.frames).toBe(causeFrames);
      expect(result?.exception?.values?.[1]?.stacktrace?.frames).toEqual([
        expect.objectContaining({ filename: './app/outer.ts', function: 'outer' }),
        expect.objectContaining({ filename: './app/inner.ts', function: 'inner' }),
      ]);
    });

    it('sends plain-path server frames as file URLs to the per-frame endpoint (Next.js < 15.2)', async () => {
      (GLOBAL_OBJ as any)._sentryNextJsVersion = '14.1.0';

      vi.mocked(fetch).mockResolvedValueOnce({ ok: true, status: 204 } as any);

      await devErrorSymbolicationEventProcessor(
        { exception: { values: [{ stacktrace: { frames: [{ filename: '/project/.next/server/app/page.js' }] } }] } },
        { originalException: errorWithStack('handler (/project/.next/server/app/page.js:1:2)') },
      );

      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining(`file=${encodeURIComponent('file:///project/.next/server/app/page.js')}`),
        expect.any(Object),
      );
    });

    it('does not symbolicate when the event has different frames than the parsed stack', async () => {
      (GLOBAL_OBJ as any)._sentryNextJsVersion = '16.0.0';
      const event: Event = { exception: { values: [{ stacktrace: { frames: [{ filename: 'app:///inner.js' }] } }] } };

      const result = await devErrorSymbolicationEventProcessor(event, {
        originalException: errorWithStack(
          'inner (file:///project/app/inner.ts:2:3)',
          'outer (file:///project/app/outer.ts:10:5)',
        ),
      });

      expect(result).toBe(event);
      expect(fetch).not.toHaveBeenCalled();
    });
  });
});
