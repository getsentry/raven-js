import { stripUrlQueryAndFragment } from '@sentry/core';
import type MagicString from 'magic-string';
import { SourceMap } from 'magic-string';
import { type BaseNode, walk } from './ast';

/**
 * The map of a rewritten module. `namesFrom` is the module's AST. With it,
 * the map gets the names of the identifiers it has segments for.
 */
export function generateMap(ms: MagicString, code: string, id: string, namesFrom?: unknown): SourceMap {
  // No `file`, because magic-string would then make `source` relative to it
  // and drop the directory from `sources`.
  const options = { source: stripUrlQueryAndFragment(id), includeContent: true, hires: true };
  if (!namesFrom) return ms.generateMap(options);

  const map = ms.generateDecodedMap(options);
  const namesByOffset = identifierNamesByOffset(namesFrom);
  const lineOffsets = [0];
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) {
    lineOffsets.push(i + 1);
  }

  const nameIndices = new Map<string, number>();
  for (const line of map.mappings) {
    for (let i = 0; i < line.length; i++) {
      const segment = line[i];
      if (segment?.length !== 4) continue;

      const [generatedColumn, sourceIndex, sourceLine, sourceColumn] = segment;
      const name = namesByOffset.get((lineOffsets[sourceLine] ?? NaN) + sourceColumn);
      if (name === undefined) continue;

      let nameIndex = nameIndices.get(name);
      if (nameIndex === undefined) {
        nameIndex = map.names.push(name) - 1;
        nameIndices.set(name, nameIndex);
      }
      line[i] = [generatedColumn, sourceIndex, sourceLine, sourceColumn, nameIndex];
    }
  }

  return new SourceMap(map);
}

function identifierNamesByOffset(ast: unknown): Map<number, string> {
  const names = new Map<number, string>();
  walk(ast, node => {
    const { name } = node as BaseNode & { name?: unknown };
    const isIdentifier = node.type === 'Identifier' || node.type === 'JSXIdentifier';
    if (isIdentifier && typeof name === 'string' && typeof node.start === 'number') {
      names.set(node.start, name);
    }
  });
  return names;
}
