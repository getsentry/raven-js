import { createCallSiteRewriter, type RewriteOutput, type TransformMeta } from '../rewriter';
import { componentAnnotationRule } from './component-annotation-oxc';
import type { Logger } from './logger';

/** For a loader, which has no plugin to give rules to. */
export function createComponentNameAnnotateHooks(
  ignoredComponents: string[],
  injectIntoHtml: boolean,
  options: { logger?: Logger } = {},
): { transform(this: void, code: string, id: string, meta?: TransformMeta): Promise<RewriteOutput | null> } {
  const rewriter = createCallSiteRewriter([componentAnnotationRule({ ignoredComponents, injectIntoHtml })], {
    logger: options.logger,
    mapNames: true,
  });

  return {
    async transform(code, id, meta) {
      return rewriter.transform(code, id, undefined, meta);
    },
  };
}
