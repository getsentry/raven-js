import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { assertSourceMapUpload, findSourceMappingUrlComments } from '@sentry-internal/test-utils';

const OUTPUT = 'dist';
// See `build.ts` for the variants.
const keepsSourceMaps = process.env.E2E_VARIANT === 'kept';

assertSourceMapUpload({
  outputDirs: [OUTPUT],
  strippedDirs: keepsSourceMaps ? [] : [OUTPUT],
  markers: {
    'entry point source': 'SOURCEMAP_MARKER_ENTRY',
    'lazy chunk source': 'SOURCEMAP_MARKER_CHUNK',
  },
});

if (keepsSourceMaps) {
  const bundles = fs.readdirSync(OUTPUT).filter(file => file.endsWith('.js'));

  for (const bundle of bundles) {
    assert.ok(fs.existsSync(path.join(OUTPUT, `${bundle}.map`)), `Expected the source map of ${bundle} to stay`);
  }
  assert.equal(
    findSourceMappingUrlComments({ outputDir: OUTPUT }).length,
    bundles.length,
    'Expected every bundle to keep its sourceMappingURL comment',
  );
}

console.log('All source map assertions passed!');
