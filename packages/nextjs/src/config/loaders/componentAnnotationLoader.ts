import {
  type CallSiteRewriter,
  componentAnnotationRule,
  createCallSiteRewriter,
  createTransformLoader,
} from '@sentry/bundler-plugins/rewriter';
import type { LoaderThis } from './types';

export type ComponentAnnotationLoaderOptions = {
  ignoredComponents?: string[];
};

// Turbopack makes a loader context for every file, so the rewriters live here.
const rewriters = new Map<string, CallSiteRewriter>();

const transformLoader = createTransformLoader<ComponentAnnotationLoaderOptions>(({ ignoredComponents = [] }) => {
  const key = JSON.stringify(ignoredComponents);
  let rewriter = rewriters.get(key);
  if (!rewriter) {
    // SWC runs after the loader and takes names only from the map it gets.
    rewriter = createCallSiteRewriter([componentAnnotationRule({ ignoredComponents })], { mapNames: true });
    rewriters.set(key, rewriter);
  }
  return rewriter;
});

/**
 * Turbopack loader that annotates React components with `data-sentry-component`,
 * `data-sentry-element`, and `data-sentry-source-file` attributes.
 *
 * This is the Turbopack equivalent of what `@sentry/bundler-plugins/webpack` does
 * via the `reactComponentAnnotation` option.
 *
 * Options:
 *   - `ignoredComponents`: List of component names to exclude from annotation.
 */
export default function componentAnnotationLoader(
  this: LoaderThis<ComponentAnnotationLoaderOptions>,
  userCode: string,
  inputMap?: unknown,
): void {
  // We do not want to cache results across builds
  this.cacheable(false);

  transformLoader.call(this, userCode, inputMap);
}
