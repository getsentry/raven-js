import * as assert from 'assert/strict';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

const DEBUG_ID_ASSIGNMENT = /_sentryDebugIds\[[^\]]+\]\s*=\s*"[\da-f-]{36}"/i;

/**
 * React Router writes the SRI hashes of the client files into the server build. They must match
 * the files as shipped, so every Sentry step that changes a client file must run before React
 * Router hashes it.
 */
export function assertSubresourceIntegrity(): void {
  const serverBuild = fs.readFileSync('build/server/index.js', 'utf8');
  const sriJson = serverBuild.match(/"sri":\s*(\{[^}]*\})/)?.[1];
  assert.ok(sriJson, 'Expected an SRI manifest in build/server/index.js');

  const integrities = JSON.parse(sriJson) as Record<string, string>;
  const files = Object.keys(integrities);
  assert.ok(files.length > 0, 'Expected SRI hashes for the client files');

  const mismatches = files.filter(url => {
    const integrity = integrities[url] as string;
    const algorithm = integrity.split('-')[0] as string;
    const content = fs.readFileSync(path.join('build/client', url));
    return integrity !== `${algorithm}-${crypto.createHash(algorithm).update(content).digest('base64')}`;
  });
  assert.deepEqual(mismatches, [], 'Expected the SRI hashes to match the client files');

  const withDebugId = files.filter(url =>
    DEBUG_ID_ASSIGNMENT.test(fs.readFileSync(path.join('build/client', url), 'utf8')),
  );
  assert.ok(withDebugId.length > 0, 'Expected hashed client files that carry a debug ID');

  console.log(`  ${files.length} SRI hash(es) match the client files, ${withDebugId.length} with a debug ID\n`);
}
