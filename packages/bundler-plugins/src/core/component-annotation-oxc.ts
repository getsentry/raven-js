import path from 'node:path';

import { stripUrlQueryAndFragment } from '@sentry/core';

import type { RewriteRule } from '../rewriter';
import type { AstNode, AttributeInsertion } from './component-annotation-oxc-ast';
import { collectOxcComponentAnnotationInsertions } from './component-annotation-oxc-walk';

const JSX_FILE_REGEXP = /^[^?#]*\.[jt]sx(?:[?#]|$)/;
const NODE_MODULES_REGEXP = /^[^?#]*[\\/]node_modules[\\/]/;
// Keep this as a superset of all JSX tag starts, because a miss skips the file.
const JSX_TAG_START_REGEXP = /<[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}.:-]*|<>/u;

function escapeAttributeValue(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function makeAttributeText(
  code: string,
  insertionOffset: number,
  attributes: AttributeInsertion['attributes'],
): string {
  const previousCharIsWhitespace = insertionOffset > 0 && /\s/.test(code[insertionOffset - 1] ?? '');
  const prefix = previousCharIsWhitespace ? '' : ' ';
  const suffix = previousCharIsWhitespace && code[insertionOffset] === '/' ? ' ' : '';
  const attributeText = attributes.map(([name, value]) => `${name}="${escapeAttributeValue(value)}"`).join(' ');

  return `${prefix}${attributeText}${suffix}`;
}

/** Adds the `data-sentry-*` attributes to the JSX of React components. */
export function componentAnnotationRule(options: {
  ignoredComponents?: string[];
  injectIntoHtml?: boolean;
}): RewriteRule {
  return {
    name: 'component-annotation',
    include: { id: JSX_FILE_REGEXP, exclude: NODE_MODULES_REGEXP, code: JSX_TAG_START_REGEXP },
    apply({ ast, code, id, state }) {
      const insertions = collectOxcComponentAnnotationInsertions(
        code,
        ast as unknown as AstNode,
        options.ignoredComponents ?? [],
        path.basename(stripUrlQueryAndFragment(id)),
        !!options.injectIntoHtml,
      );

      for (const { offset, attributes } of insertions) {
        state.insert(offset, makeAttributeText(code, offset, attributes));
      }
    },
  };
}
