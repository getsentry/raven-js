type FlagValues = Record<string, boolean | undefined>;

/**
 * Vite replaces the flags itself, through `define`. Rollup has no
 * `define`, so a transform replaces them.
 */
export function createFlagReplacement(
  buildTool: 'rollup' | 'vite',
  replacementValues: FlagValues,
): { hooks: { config?: () => { define: FlagValues } }; inTransform: boolean } {
  const hasFlags = Object.keys(replacementValues).length > 0;

  if (buildTool === 'vite') {
    return { hooks: hasFlags ? { config: () => ({ define: replacementValues }) } : {}, inTransform: false };
  }

  return { hooks: {}, inTransform: hasFlags };
}
