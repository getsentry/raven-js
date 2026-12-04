import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');

// Cloudflare bundlers set `workerd`, `worker` and `browser`, and the first
// matching key wins. A subpath with a worker entry needs `workerd` before
// `browser`, or Cloudflare gets the browser entry. Where `worker` goes is a
// per-package choice: webpack `target: 'webworker'` builds for browser Web
// Workers set `worker` and `browser` too.
function findMissingWorkerd(name, exportsField) {
  const found = [];
  for (const [subpath, conditions] of Object.entries(exportsField)) {
    if (!conditions || typeof conditions !== 'object') continue;
    const keys = Object.keys(conditions);
    const browser = keys.indexOf('browser');
    if (browser === -1 || !keys.some(key => key === 'worker' || key === 'workerd')) continue;
    const workerd = keys.indexOf('workerd');
    if (workerd === -1 || workerd > browser) {
      found.push(`${name} ${subpath}`);
    }
  }
  return found;
}

describe('package exports', () => {
  it('put `workerd` before `browser` in subpaths with a worker entry', () => {
    const found = [];
    for (const dir of readdirSync(join(ROOT, 'packages'))) {
      const file = join(ROOT, 'packages', dir, 'package.json');
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, 'utf8'));
      if (pkg.exports && typeof pkg.exports === 'object') {
        found.push(...findMissingWorkerd(pkg.name, pkg.exports));
      }
    }
    expect(found).toEqual([]);
  });
});

describe('dev-packages tests', () => {
  // New tests must exercise the default, span streaming. Do not add files
  // to the baseline; remove them when they stop setting `traceLifecycle`.
  it('do not set `traceLifecycle` outside the baseline', () => {
    const baseline = new Set(JSON.parse(readFileSync(join(ROOT, 'scripts/trace-lifecycle-baseline.json'), 'utf8')));
    const files = execFileSync('git', ['grep', '--untracked', '-l', 'traceLifecycle', '--', 'dev-packages'], {
      cwd: ROOT,
      encoding: 'utf8',
    })
      .trim()
      .split('\n');
    expect(files.filter(file => !baseline.has(file))).toEqual([]);
  });
});
