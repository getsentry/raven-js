import { beforeAll, describe, expect, it, vi } from 'vitest';
import { addImport } from '../../src/rewriter/imports';
import { wrapArrayLiteral } from '../../src/rewriter/arrays';
import { type BaseNode, walk } from '../../src/rewriter/ast';
import { loadParser, parseModule } from '../../src/rewriter/parse';
import { createCallSiteRewriter, type RewriteRule, type RuleContext } from '../../src/rewriter/rewriter';
import MagicString from 'magic-string';
import { parseAst } from 'rolldown/parseAst';

beforeAll(async () => {
  await loadParser();
});

function wrapArrays(ctx: RuleContext): void {
  walk(ctx.ast, node => {
    if (node.type === 'ArrayExpression') {
      wrapArrayLiteral(ctx.state, node, 'array', names => `wrap({ ${names.join(', ')} })`);
    }
  });
  if (ctx.state.needsImport) addImport(ctx.state, ctx.ast, "import { wrap } from 'sentry';");
}

const arrayRule: RewriteRule = { name: 'arrays', include: { id: /\.ts$/, contains: ['['] }, apply: wrapArrays };
const CLIENT = { environment: { name: 'client' } };

describe('createCallSiteRewriter', () => {
  it('rewrites a matching module with a source map', () => {
    const result = createCallSiteRewriter([arrayRule]).transform('f([a]);', '/app/a.ts');
    expect(result).not.toBeInstanceOf(Promise);
    const { code, map } = result as { code: string; map: { mappings: string } };
    expect(code).toBe("import { wrap } from 'sentry';\nf(wrap({ a }));");
    expect(map.mappings).not.toBe('');
  });

  it('returns null when nothing changed', () => {
    expect(createCallSiteRewriter([arrayRule]).transform('f([]);', '/app/a.ts')).toBeNull();
  });

  it.each([
    ['the id does not match', 'f([a]);', '/app/a.css'],
    ['the source lacks a substring', 'f(a);', '/app/a.ts'],
  ])('does not parse when %s', (_, code, id) => {
    const parse = vi.fn(parseModule);
    expect(createCallSiteRewriter([arrayRule], { parse }).transform(code, id)).toBeNull();
    expect(parse).not.toHaveBeenCalled();
  });

  it('matches on the basename', () => {
    const rule: RewriteRule = { ...arrayRule, include: { basename: /^\+page\.ts$/ } };
    const rewriter = createCallSiteRewriter([rule]);
    expect(rewriter.transform('f([a]);', '/app/routes/+page.ts')).not.toBeNull();
    expect(rewriter.transform('f([a]);', '/app/+page.ts/other.ts')).toBeNull();
  });

  it('returns null when the module does not parse', () => {
    expect(createCallSiteRewriter([arrayRule]).transform('f([a);', '/app/a.ts')).toBeNull();
  });

  it('uses the given parser', () => {
    const parse = vi.fn(parseModule);
    createCallSiteRewriter([arrayRule], { parse }).transform('f([a]);', '/app/a.ts');
    expect(parse).toHaveBeenCalledWith('f([a]);', '/app/a.ts');
  });

  it("parses with Rolldown's `this.parse` when the context is Rolldown's", () => {
    const parse = vi.fn(parseAst);
    const context = { meta: { rolldownVersion: '1.2.11' }, parse };
    const code = 'const a: string[] = [];\nf([a]);';

    const result = createCallSiteRewriter([arrayRule]).transform(code, '/app/a.ts', context);
    expect(parse).toHaveBeenCalledWith(code, { lang: 'ts', preserveParens: false });
    expect((result as { code: string }).code).toBe(
      (createCallSiteRewriter([arrayRule]).transform(code, '/app/a.ts') as { code: string }).code,
    );
  });

  it("does not use Rollup's `this.parse`", () => {
    const parse = vi.fn();
    createCallSiteRewriter([arrayRule]).transform('f([a]);', '/app/a.ts', { meta: {}, parse });
    expect(parse).not.toHaveBeenCalled();
  });

  it('prefers the parser given in the options over the context', () => {
    const parse = vi.fn(parseModule);
    const contextParse = vi.fn();
    createCallSiteRewriter([arrayRule], { parse }).transform('f([a]);', '/app/a.ts', {
      meta: { rolldownVersion: '1.2.11' },
      parse: contextParse,
    });
    expect(parse).toHaveBeenCalled();
    expect(contextParse).not.toHaveBeenCalled();
  });

  it('runs every matching rule on one parse and one set of edits', () => {
    const parse = vi.fn(parseModule);
    const second: RewriteRule = {
      name: 'second',
      include: {},
      apply: ({ state, ast }) => addImport(state, ast, "import 'second';"),
    };
    const result = createCallSiteRewriter([arrayRule, second], { parse }).transform('f([a]);', '/app/a.ts');
    expect(parse).toHaveBeenCalledTimes(1);
    expect((result as { code: string }).code).toBe("import { wrap } from 'sentry';\nimport 'second';\nf(wrap({ a }));");
  });

  it('returns a promise once a rule is async, and runs the later rules after it', async () => {
    const order: string[] = [];
    const rules: RewriteRule[] = [
      {
        name: 'async',
        include: {},
        apply: async () => {
          await Promise.resolve();
          order.push('async');
        },
      },
      { name: 'sync', include: {}, apply: ctx => (order.push('sync'), wrapArrays(ctx)) },
    ];
    const result = createCallSiteRewriter(rules).transform('f([a]);', '/app/a.ts');
    expect(result).toBeInstanceOf(Promise);
    expect((await result)?.code).toContain('wrap({ a })');
    expect(order).toEqual(['async', 'sync']);
  });

  it('warns about skipped sites, also when nothing changed', () => {
    const warn = vi.fn();
    const result = createCallSiteRewriter([arrayRule], { logger: { warn } }).transform('f([g()]);', '/app/a.ts');
    expect(result).toBeNull();
    expect(warn).toHaveBeenCalledWith('[Sentry] Could not auto-instrument array in /app/a.ts.');
  });

  it.each([
    ['the id is excluded', { exclude: /node_modules/ }, undefined],
    ['the source fails the pattern', { code: /<[A-Z]/ }, undefined],
    ['the environment has another name', { environment: 'ssr' }, { environment: { name: 'client' } }],
    ['there is no environment', { environment: 'ssr' }, undefined],
    ['the environment fails the test', { environment: (name?: string) => name !== 'client' }, CLIENT],
  ])('does not parse when %s', (_, include, context) => {
    const parse = vi.fn(parseModule);
    const rewriter = createCallSiteRewriter([{ ...arrayRule, include }], { parse });
    expect(rewriter.transform('f([a]);', '/app/node_modules/a.ts', context)).toBeNull();
    expect(parse).not.toHaveBeenCalled();
  });

  it.each([
    ['an exclude pattern', { exclude: /node_modules/ }, undefined],
    ['a source pattern', { code: /\[a\]/ }, undefined],
    ['an environment name', { environment: 'client' }, CLIENT],
    ['an environment test', { environment: (name?: string) => name === undefined }, undefined],
  ])('runs a rule that matches on %s', (_, include, context) => {
    const rewriter = createCallSiteRewriter([{ ...arrayRule, include }]);
    expect(rewriter.transform('f([a]);', '/app/a.ts', context)).not.toBeNull();
  });

  it('hands each rule the plugin context', () => {
    const apply = vi.fn();
    createCallSiteRewriter([{ name: 'spy', include: {}, apply }]).transform('const a = 1;', '/app/a.ts', CLIENT);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ plugin: CLIENT }));
  });

  describe('a rule that fails', () => {
    const importRule: RewriteRule = {
      name: 'import',
      include: {},
      apply: ({ state, ast }) => addImport(state, ast, "import { wrap } from 'sentry';"),
    };
    const failing = (fail: () => void | Promise<void>): RewriteRule => ({
      name: 'failing',
      include: {},
      apply: ctx => {
        importRule.apply(ctx);
        ctx.state.report.skipped.push('site');
        ctx.state.needsImport = true;
        return fail();
      },
    });

    it.each([
      [
        'throws',
        () => {
          throw new Error('broken');
        },
      ],
      ['rejects', () => Promise.reject(new Error('broken'))],
    ])('loses its changes when it %s, and the other rules run', async (_, fail) => {
      const warn = vi.fn();
      const seen: boolean[] = [];
      const spy: RewriteRule = { name: 'spy', include: {}, apply: ({ state }) => void seen.push(state.needsImport) };
      const rules = [arrayRule, failing(fail), spy, importRule];

      const result = await createCallSiteRewriter(rules, { logger: { warn } }).transform('g();', '/app/a.ts');
      expect(result?.code).toBe("import { wrap } from 'sentry';\ng();");
      expect(seen).toEqual([false]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('[Sentry] Skipped the "failing" rule in /app/a.ts: broken');
    });

    it('warns on the console without a logger', () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const rewriter = createCallSiteRewriter([
        failing(() => {
          throw new Error('broken');
        }),
      ]);

      expect(rewriter.transform('g();', '/app/a.ts')).toBeNull();
      expect(warn).toHaveBeenCalledWith('[Sentry] Skipped the "failing" rule in /app/a.ts: broken');
      warn.mockRestore();
    });
  });

  describe('rules with edits that overlap', () => {
    const insertInArrays: RewriteRule = {
      name: 'insert',
      include: {},
      apply: ({ ast, state }) =>
        walk(ast, node => {
          if (node.type === 'ArrayExpression') state.insert(node.start + 1, '/* first */');
        }),
    };

    it('drops the later rule and keeps the earlier one', () => {
      const warn = vi.fn();
      const rewriter = createCallSiteRewriter([insertInArrays, arrayRule], { logger: { warn } });

      expect(rewriter.transform('f([a]);', '/app/a.ts')).toEqual(
        expect.objectContaining({ code: 'f([/* first */a]);' }),
      );
      expect(warn).toHaveBeenCalledWith(
        '[Sentry] Skipped the "arrays" rule in /app/a.ts: its edits overlap those of the "insert" rule.',
      );
    });

    it('drops a rule with edits that overlap each other', () => {
      const warn = vi.fn();
      const both: RewriteRule = {
        name: 'both',
        include: {},
        apply: ctx => (insertInArrays.apply(ctx), wrapArrays(ctx)),
      };

      expect(createCallSiteRewriter([both], { logger: { warn } }).transform('f([a]);', '/app/a.ts')).toBeNull();
      expect(warn).toHaveBeenCalledWith('[Sentry] Skipped the "both" rule in /app/a.ts: its edits overlap each other.');
    });

    it('keeps both rules when the edits only touch', () => {
      const around: RewriteRule = {
        name: 'around',
        include: {},
        apply: ({ ast, state }) =>
          walk(ast, node => {
            if (node.type !== 'ArrayExpression') return;
            state.insert(node.start, 'g(');
            state.insert(node.end, ')');
          }),
      };
      const result = createCallSiteRewriter([around, arrayRule]).transform('f([a]);', '/app/a.ts');

      expect((result as { code: string }).code).toBe("import { wrap } from 'sentry';\nf(g(wrap({ a })));");
    });
  });

  describe('a rule that does not read the AST', () => {
    const textRule: RewriteRule = {
      name: 'text',
      include: {},
      apply: ({ code, state }) => state.replace(code.indexOf('a'), code.indexOf('a') + 1, 'b'),
    };

    it('does not make the rewriter parse', () => {
      const parse = vi.fn(parseModule);
      const result = createCallSiteRewriter([textRule], { parse }).transform('f([a]);', '/app/a.ts');

      expect((result as { code: string }).code).toBe('f([b]);');
      expect(parse).not.toHaveBeenCalled();
    });

    it('runs on a module that does not parse, and the other rules are skipped without a warning', () => {
      const warn = vi.fn();
      const parse = vi.fn(parseModule);
      const rules = [arrayRule, textRule, { ...arrayRule, name: 'again' }];
      const result = createCallSiteRewriter(rules, { parse, logger: { warn } }).transform('f([a);', '/app/a.ts');

      expect((result as { code: string }).code).toBe('f([b);');
      expect(parse).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it("writes to the bundler's MagicString when it gets one", () => {
    const magicString = new MagicString('f([a]);');
    const result = createCallSiteRewriter([arrayRule]).transform('f([a]);', '/app/a.ts', undefined, { magicString });

    expect(result).toEqual({ code: magicString });
    expect(magicString.toString()).toBe("import { wrap } from 'sentry';\nf(wrap({ a }));");
  });

  it("leaves the bundler's MagicString alone when nothing changed", () => {
    const magicString = new MagicString('f([]);');

    expect(createCallSiteRewriter([arrayRule]).transform('f([]);', '/app/a.ts', undefined, { magicString })).toBeNull();
    expect(magicString.hasChanged()).toBe(false);
  });

  it('hands each rule the module', () => {
    let seen: Partial<RuleContext> = {};
    const rule: RewriteRule = { name: 'spy', include: {}, apply: ctx => void (seen = ctx) };
    createCallSiteRewriter([rule]).transform('const a = 1;', '/app/a.ts');
    expect(seen.code).toBe('const a = 1;');
    expect(seen.id).toBe('/app/a.ts');
    expect((seen.ast?.body[0] as BaseNode).type).toBe('VariableDeclaration');
  });
});
