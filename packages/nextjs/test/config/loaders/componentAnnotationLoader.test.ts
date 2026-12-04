import type * as Rewriter from '@sentry/bundler-plugins/rewriter';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ComponentAnnotationLoaderOptions } from '../../../src/config/loaders/componentAnnotationLoader';
import componentAnnotationLoader from '../../../src/config/loaders/componentAnnotationLoader';
import type { LoaderThis } from '../../../src/config/loaders/types';

const { createCallSiteRewriterSpy } = vi.hoisted(() => ({ createCallSiteRewriterSpy: vi.fn() }));

vi.mock('@sentry/bundler-plugins/rewriter', async importOriginal => {
  const actual = await importOriginal<typeof Rewriter>();
  createCallSiteRewriterSpy.mockImplementation(actual.createCallSiteRewriter);
  return { ...actual, createCallSiteRewriter: createCallSiteRewriterSpy };
});

const COMPONENT = 'export function Button() {\n  return <div>hello</div>;\n}\n';
const ANNOTATED_DIV = '<div data-sentry-component="Button" data-sentry-source-file="Button.tsx">';

type LoaderContext = LoaderThis<ComponentAnnotationLoaderOptions> & {
  callback: ReturnType<typeof vi.fn>;
  done: Promise<void>;
};

function createMockLoaderContext(
  options: ComponentAnnotationLoaderOptions = {},
  resourcePath = '/app/components/Button.tsx',
): LoaderContext {
  let resolve: () => void;
  const done = new Promise<void>(r => (resolve = r));
  const callback = vi.fn(() => resolve());
  return {
    resourcePath,
    addDependency: vi.fn(),
    cacheable: vi.fn(),
    async: vi.fn().mockReturnValue(callback),
    callback,
    getOptions: vi.fn().mockReturnValue(options),
    done,
  };
}

describe('componentAnnotationLoader', () => {
  beforeEach(() => {
    createCallSiteRewriterSpy.mockClear();
  });

  it('gives the annotated code and a source map with names to the callback', async () => {
    const ctx = createMockLoaderContext();

    componentAnnotationLoader.call(ctx, COMPONENT);
    await ctx.done;

    expect(ctx.async).toHaveBeenCalled();
    expect(ctx.callback).toHaveBeenCalledWith(
      null,
      expect.stringContaining(ANNOTATED_DIV),
      expect.objectContaining({
        sources: ['/app/components/Button.tsx'],
        names: expect.arrayContaining(['Button']),
      }),
    );
  });

  it('passes a file without JSX through with its source map', async () => {
    const ctx = createMockLoaderContext();

    componentAnnotationLoader.call(ctx, 'export const answer = 42;', 'input map');
    await ctx.done;

    expect(ctx.callback).toHaveBeenCalledWith(null, 'export const answer = 42;', 'input map');
  });

  it('passes a file with a syntax error through', async () => {
    const ctx = createMockLoaderContext();
    const brokenCode = 'export const App = () => <div>;';

    componentAnnotationLoader.call(ctx, brokenCode);
    await ctx.done;

    expect(ctx.callback).toHaveBeenCalledWith(null, brokenCode, undefined);
  });

  it('sets cacheable(false)', async () => {
    const ctx = createMockLoaderContext();

    componentAnnotationLoader.call(ctx, COMPONENT);
    await ctx.done;

    expect(ctx.cacheable).toHaveBeenCalledWith(false);
  });

  it('reads options via getOptions() (webpack 5)', async () => {
    const ctx = createMockLoaderContext({ ignoredComponents: ['Button'] });

    componentAnnotationLoader.call(ctx, COMPONENT);
    await ctx.done;

    expect(ctx.callback).toHaveBeenCalledWith(null, COMPONENT, undefined);
  });

  it('reads options via this.query (webpack 4)', async () => {
    const { getOptions: _, ...rest } = createMockLoaderContext() as LoaderContext & { getOptions: unknown };
    const ctx = { ...rest, query: { ignoredComponents: ['Button'] } } as LoaderContext;

    componentAnnotationLoader.call(ctx, COMPONENT);
    await ctx.done;

    expect(ctx.callback).toHaveBeenCalledWith(null, COMPONENT, undefined);
  });

  it('makes one rewriter for all files with the same options', async () => {
    const options = { ignoredComponents: ['OnlyInThisTest'] };
    const first = createMockLoaderContext({ ...options }, '/app/components/Button.tsx');
    const second = createMockLoaderContext({ ...options }, '/app/components/Other.tsx');
    const otherOptions = createMockLoaderContext({ ignoredComponents: ['AlsoOnlyInThisTest'] });

    componentAnnotationLoader.call(first, COMPONENT);
    componentAnnotationLoader.call(second, COMPONENT);
    componentAnnotationLoader.call(otherOptions, COMPONENT);
    await Promise.all([first.done, second.done, otherOptions.done]);

    expect(createCallSiteRewriterSpy).toHaveBeenCalledTimes(2);
    expect(second.callback).toHaveBeenCalledWith(
      null,
      expect.stringContaining('data-sentry-source-file="Other.tsx"'),
      expect.anything(),
    );
  });
});
