import { describe, expect, it, vi } from 'vitest';
import { componentAnnotationRule } from '../../src/core/component-annotation-oxc';
import type { CallSiteRewriter, RewriteRule } from '../../src/rewriter/rewriter';
import {
  createTransformLoader,
  createTransformLoaderRule,
  type LoaderContextLike,
  type TransformLoaderOptions,
} from '../../src/rewriter/transform-loader';
import webpackLoader from '../../src/webpack/transform-loader';

const LOADER_PATH = '/loaders/transform-loader.js';
const COMPONENT = 'export function App() {\n  return <div>hello</div>;\n}\n';

type Callback = ReturnType<typeof vi.fn<LoaderContextLike<unknown>['callback']>>;

function loaderContext<Options>(
  options: Options,
  resourcePath = '/src/App.tsx',
): LoaderContextLike<Options> & { callback: Callback; done: Promise<void> } {
  let resolve: () => void;
  const done = new Promise<void>(r => (resolve = r));
  const callback = vi.fn<LoaderContextLike<Options>['callback']>(() => resolve());
  return { resourcePath, getOptions: () => options, async: () => callback, callback, done };
}

function rewriterWith(transform: CallSiteRewriter['transform']): CallSiteRewriter {
  return { transform: vi.fn(transform) };
}

describe('createTransformLoader', () => {
  it('gives the rewritten code and its map to webpack', async () => {
    const map = { version: 3 };
    const rewriter = rewriterWith(() => ({ code: 'rewritten', map: map as never }));
    const ctx = loaderContext({ rewriter });

    createTransformLoader<TransformLoaderOptions>(options => options.rewriter).call(ctx, 'source', { input: true });
    await ctx.done;

    expect(rewriter.transform).toHaveBeenCalledWith('source', '/src/App.tsx');
    expect(ctx.callback).toHaveBeenCalledWith(null, 'rewritten', map);
  });

  it('waits for a rewriter that returns a promise', async () => {
    const ctx = loaderContext({});

    createTransformLoader(() => rewriterWith(async () => ({ code: 'rewritten' }))).call(ctx, 'source', 'input map');
    await ctx.done;

    // Without a map from the rewriter, the map of the earlier loader stays.
    expect(ctx.callback).toHaveBeenCalledWith(null, 'rewritten', 'input map');
  });

  it.each<[string, () => CallSiteRewriter | undefined]>([
    ['the rewriter changes nothing', () => rewriterWith(() => null)],
    ['there is no rewriter', () => undefined],
    [
      'the rewriter throws',
      () =>
        rewriterWith(() => {
          throw new Error('broken');
        }),
    ],
    ['the rewriter rejects', () => rewriterWith(() => Promise.reject(new Error('broken')))],
    [
      'the options cannot be read',
      () => {
        throw new Error('no options');
      },
    ],
  ])('passes the module and its map through when %s', async (_name, rewriterFor) => {
    const ctx = loaderContext({});

    createTransformLoader(rewriterFor).call(ctx, 'source', 'input map');
    await ctx.done;

    expect(ctx.callback).toHaveBeenCalledTimes(1);
    expect(ctx.callback).toHaveBeenCalledWith(null, 'source', 'input map');
  });

  it('reads the options from `query` on webpack 4', async () => {
    const rewriterFor = vi.fn(() => undefined);
    const { getOptions: _, ...ctx } = loaderContext({});

    createTransformLoader(rewriterFor).call({ ...ctx, query: { fromQuery: true } }, 'source');
    await ctx.done;

    expect(rewriterFor).toHaveBeenCalledWith({ fromQuery: true });
  });

  it('uses `this.callback` when `this.async()` returns nothing', () => {
    const ctx = { ...loaderContext({}), async: () => undefined };

    createTransformLoader(() => rewriterWith(() => ({ code: 'rewritten' }))).call(ctx, 'source');

    expect(ctx.callback).toHaveBeenCalledWith(null, 'rewritten', undefined);
  });
});

describe('createTransformLoaderRule', () => {
  const annotation = componentAnnotationRule({});
  const ruleWithoutId: RewriteRule = { name: 'no-id', include: { basename: /^entry\./ }, apply: () => undefined };

  it('returns nothing without rules', () => {
    expect(createTransformLoaderRule(LOADER_PATH, [])).toBeUndefined();
  });

  it('runs the loader before the other loaders, only for the modules of the rules', () => {
    const rule = createTransformLoaderRule(LOADER_PATH, [annotation]);

    expect(rule).toEqual({
      test: [annotation.include.id],
      enforce: 'pre',
      use: [{ loader: LOADER_PATH, options: { rewriter: { transform: expect.any(Function) } } }],
    });
  });

  it('runs the loader for every module when a rule has no id pattern', () => {
    expect(createTransformLoaderRule(LOADER_PATH, [annotation, ruleWithoutId])).not.toHaveProperty('test');
  });

  it('gives the webpack loader a rewriter that writes identifier names to the map', async () => {
    const rule = createTransformLoaderRule(LOADER_PATH, [annotation]);
    const ctx = loaderContext(rule?.use[0].options as TransformLoaderOptions);

    webpackLoader.call(ctx, COMPONENT);
    await ctx.done;

    expect(ctx.callback).toHaveBeenCalledWith(
      null,
      expect.stringContaining('<div data-sentry-component="App" data-sentry-source-file="App.tsx">'),
      expect.objectContaining({ sources: ['/src/App.tsx'], names: expect.arrayContaining(['App']) }),
    );
  });

  it('sends the warning for a dropped rule to the logger', async () => {
    const logger = { warn: vi.fn() };
    const throwing: RewriteRule = {
      name: 'throwing',
      include: { id: /\.tsx$/ },
      apply: () => {
        throw new Error('broken');
      },
    };
    const rule = createTransformLoaderRule(LOADER_PATH, [throwing], { logger });
    const ctx = loaderContext(rule?.use[0].options as TransformLoaderOptions);

    webpackLoader.call(ctx, COMPONENT);
    await ctx.done;

    expect(ctx.callback).toHaveBeenCalledWith(null, COMPONENT, undefined);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('Skipped the "throwing" rule'));
  });
});
