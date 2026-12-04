import type { RewriteRule } from '../rewriter';

type FlagValues = Record<string, boolean | undefined>;

/**
 * Vite replaces the flags itself, through `define`. Rollup has no
 * `define`, so a rule replaces them.
 */
export function createFlagReplacement(
  buildTool: 'rollup' | 'vite',
  replacementValues: FlagValues,
): { hooks: { config?: () => { define: FlagValues } }; rules: RewriteRule[] } {
  const hasFlags = Object.keys(replacementValues).length > 0;

  if (buildTool === 'vite') {
    return { hooks: hasFlags ? { config: () => ({ define: replacementValues }) } : {}, rules: [] };
  }

  return { hooks: {}, rules: hasFlags ? [flagReplacementRule(replacementValues)] : [] };
}

function flagReplacementRule(replacementValues: FlagValues): RewriteRule {
  return {
    name: 'bundle-size-flags',
    include: { code: /__(?:SENTRY|RRWEB)_/ },
    apply({ code, state }) {
      for (const [flag, value] of Object.entries(replacementValues)) {
        for (let start = code.indexOf(flag); start !== -1; start = code.indexOf(flag, start + flag.length)) {
          state.replace(start, start + flag.length, String(value));
        }
      }
    },
  };
}
