import {
  createCallSiteRewriter,
  type PluginContextLike,
  type RewriteOutput,
  type RewriterOptions,
  type RewriteRule,
  type TransformMeta,
} from './rewriter';

type TransformHook = (
  this: PluginContextLike | void,
  code: string,
  id: string,
  meta?: TransformMeta,
) => RewriteOutput | null | Promise<RewriteOutput | null>;

export interface TransformPlugin {
  name: string;
  enforce?: 'pre';
  transform: TransformHook | { filter?: { id: RegExp[] }; handler: TransformHook };
}

/**
 * A Rollup or Vite plugin that runs the rules on every module, in one pass.
 * Returns `undefined` without rules.
 */
export function createTransformPlugin(
  buildTool: 'rollup' | 'vite',
  rules: RewriteRule[],
  options?: RewriterOptions,
): TransformPlugin | undefined {
  if (rules.length === 0) return undefined;

  const rewriter = createCallSiteRewriter(rules, options);
  const handler: TransformHook = function (code, id, meta) {
    return rewriter.transform(code, id, this ?? undefined, meta);
  };
  const name = `sentry-${buildTool}-transform`;

  // Rollup 3 only takes a function.
  if (buildTool === 'rollup') return { name, transform: handler };

  // With a filter, Vite does not call the hook for other modules.
  const ids = rules.map(rule => rule.include.id).filter(id => id !== undefined);
  const filter = ids.length === rules.length ? { id: ids } : undefined;
  return { name, enforce: 'pre', transform: { ...(filter && { filter }), handler } };
}
