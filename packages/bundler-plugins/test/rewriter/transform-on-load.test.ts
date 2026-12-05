import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { componentAnnotationRule } from '../../src/core/component-annotation-oxc';
import type { RewriteRule } from '../../src/rewriter/rewriter';
import { createTransformOnLoad } from '../../src/rewriter/transform-on-load';

const COMPONENT = 'export function App() {\n  return <div>hello</div>;\n}\n';
const ANNOTATED =
  'export function App() {\n  return <div data-sentry-component="App" data-sentry-source-file="App.tsx">hello</div>;\n}\n';
const MAP_COMMENT = '\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,';

function ruleFor(id: RegExp | undefined, apply: RewriteRule['apply'] = () => undefined): RewriteRule {
  return { name: 'test', include: { id }, apply };
}

describe('createTransformOnLoad', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-transform-on-load-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function write(name: string, content: string): string {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(file, content);
    return file;
  }

  it('returns undefined without rules', () => {
    expect(createTransformOnLoad([])).toBeUndefined();
  });

  describe('filter', () => {
    it('is the id of a single rule', () => {
      const id = /\.tsx$/;

      expect(createTransformOnLoad([ruleFor(id)])?.filter).toBe(id);
    });

    it.each([
      ['there is more than one rule', [ruleFor(/\.tsx$/), ruleFor(/routes\//)]],
      ['the rule has no id', [ruleFor(undefined)]],
      ['the id has flags', [ruleFor(/\.tsx$/i)]],
    ])('matches every script file when %s', (_, rules) => {
      const filter = createTransformOnLoad(rules)?.filter;

      expect(['/a.js', '/a.mjs', '/a.cts', '/a.jsx', '/a.tsx'].every(file => filter?.test(file))).toBe(true);
      expect(filter?.test('/a.css')).toBe(false);
    });
  });

  describe('load', () => {
    const annotation = (): NonNullable<ReturnType<typeof createTransformOnLoad>> =>
      createTransformOnLoad([componentAnnotationRule({})])!;

    it('returns the rewritten code and the loader of the file', async () => {
      const file = write('App.tsx', COMPONENT);

      await expect(annotation().load(file)).resolves.toEqual({ contents: ANNOTATED, loader: 'tsx' });
    });

    it('adds the map as a comment with `inlineMap`', async () => {
      const file = write('App.tsx', COMPONENT);

      const result = await createTransformOnLoad([componentAnnotationRule({})], { inlineMap: true })!.load(file);

      const [code, encodedMap] = result!.contents.split(MAP_COMMENT);
      expect(code).toBe(ANNOTATED);
      const map = JSON.parse(Buffer.from(encodedMap!, 'base64').toString());
      expect(map).toMatchObject({ sources: [file], sourcesContent: [COMPONENT] });
    });

    it.each([
      ['App.jsx', 'jsx'],
      ['App.tsx', 'tsx'],
    ])('gives %s the %s loader', async (name, loader) => {
      const result = await annotation().load(write(name, COMPONENT));

      expect(result?.loader).toBe(loader);
    });

    it('takes the loader from the options of the build', async () => {
      const file = write('App.tsx', COMPONENT);

      const result = await annotation().load(file, { '.tsx': 'jsx' });

      expect(result?.loader).toBe('jsx');
    });

    it('leaves a file whose loader is not a script loader', async () => {
      const file = write('App.tsx', COMPONENT);

      await expect(annotation().load(file, { '.tsx': 'text' })).resolves.toBeUndefined();
    });

    it('leaves a file that no rule changes', async () => {
      const file = write('plain.tsx', 'export const answer = 42;\n');

      await expect(annotation().load(file)).resolves.toBeUndefined();
    });

    it('leaves a file that it cannot read', async () => {
      await expect(annotation().load(path.join(tmpDir, 'missing.tsx'))).resolves.toBeUndefined();
    });

    it('does not read a file with an unknown extension', async () => {
      const apply = vi.fn();
      const file = write('styles.css', 'a {}');

      await expect(createTransformOnLoad([ruleFor(undefined, apply)])!.load(file)).resolves.toBeUndefined();
      expect(apply).not.toHaveBeenCalled();
    });
  });
});
