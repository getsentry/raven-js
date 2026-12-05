import * as fs from 'node:fs';
import * as path from 'node:path';
import { createCallSiteRewriter, type RewriterOptions, type RewriteRule } from './rewriter';

const SCRIPT_FILE_REGEXP = /\.[cm]?[jt]sx?$/;

const DEFAULT_LOADERS: Record<string, string> = {
  '.js': 'js',
  '.cjs': 'js',
  '.mjs': 'js',
  '.jsx': 'jsx',
  '.ts': 'ts',
  '.cts': 'ts',
  '.mts': 'ts',
  '.tsx': 'tsx',
};
const SCRIPT_LOADERS = new Set(Object.values(DEFAULT_LOADERS));

export interface OnLoadResult {
  contents: string;
  loader: string;
}

export interface TransformOnLoad {
  /** Matches every module that a rule can run on. */
  filter: RegExp;
  /**
   * Reads one module and runs the rules on it. Resolves with `undefined`
   * for a module that the bundler must load itself.
   *
   * @param loaders the `loader` option of the build
   */
  load(file: string, loaders?: Record<string, string>): Promise<OnLoadResult | undefined>;
}

export interface TransformOnLoadOptions extends RewriterOptions {
  /**
   * Adds the map of the edits to the code as a comment. esbuild merges it
   * into the map of the build. Bun does not read it.
   */
  inlineMap?: boolean;
}

/**
 * The parts of an esbuild or Bun `onLoad` callback that runs the rules on
 * every module, in one pass. Returns `undefined` without rules.
 *
 * These bundlers take the content of a module from the first `onLoad`
 * callback that returns one. A module that another plugin loads does not
 * get to the rules.
 */
export function createTransformOnLoad(
  rules: RewriteRule[],
  { inlineMap, ...options }: TransformOnLoadOptions = {},
): TransformOnLoad | undefined {
  if (rules.length === 0) return undefined;

  const rewriter = createCallSiteRewriter(rules, options);

  return {
    filter: filterFor(rules),
    async load(file, loaders) {
      const extension = path.extname(file);
      const loader = loaders?.[extension] ?? DEFAULT_LOADERS[extension];
      if (!loader || !SCRIPT_LOADERS.has(loader)) return undefined;

      try {
        const source = await fs.promises.readFile(file, 'utf8');
        const output = await rewriter.transform(source, file);
        if (!output) return undefined;

        const contents =
          inlineMap && output.map ? `${output.code}\n//# sourceMappingURL=${output.map.toUrl()}` : output.code;
        return { contents, loader };
      } catch {
        return undefined;
      }
    },
  };
}

/**
 * With the id of the rule as the filter, the bundler does not call into
 * JavaScript for other modules. esbuild reads only the source of the
 * expression, so an id with flags is not used.
 */
function filterFor(rules: RewriteRule[]): RegExp {
  const id = rules.length === 1 ? rules[0]?.include.id : undefined;
  return id && !id.flags ? id : SCRIPT_FILE_REGEXP;
}
