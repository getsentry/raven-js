import { describe, expect, it } from 'vitest';

import { checkFixPrHasTest, missingTestReason, OVERRIDE_LABEL } from './fix-pr-test-check.mjs';
import { setup } from './github-test-utils.mjs';

const src = { filename: 'packages/core/src/client.ts', status: 'modified' };
const unitTest = { filename: 'packages/core/test/lib/client.test.ts', status: 'modified' };
const check = (title, files, labels = []) => missingTestReason({ title, labels, files });

describe('missingTestReason', () => {
  it('flags a fix PR that changes source without a test', () => {
    expect(check('fix(core): Do a thing', [src])).toContain(OVERRIDE_LABEL);
    expect(check('fix: Do a thing', [src])).toBeDefined();
    expect(check('fix(core)!: Do a thing', [src])).toBeDefined();
  });

  it.each([
    ['a unit test', unitTest],
    ['an integration test', { filename: 'dev-packages/node-integration-tests/suites/x/test.ts', status: 'added' }],
    ['a spec file', { filename: 'packages/core/src/x.spec.ts', status: 'added' }],
  ])('accepts a fix PR with %s', (_name, testFile) => {
    expect(check('fix(core): Do a thing', [src, testFile])).toBeUndefined();
  });

  it('does not count a removed test', () => {
    expect(check('fix(core): Do a thing', [src, { ...unitTest, status: 'removed' }])).toBeDefined();
  });

  it.each([
    ['a feat PR', 'feat(core): Add a thing', [src]],
    ['a fix(deps) PR', 'fix(deps): Bump @sentry/cli', [src]],
    [
      'a fix PR without source changes',
      'fix(ci): Repair workflow',
      [{ filename: '.github/x.yml', status: 'modified' }],
    ],
  ])('ignores %s', (_name, title, files) => {
    expect(check(title, files)).toBeUndefined();
  });

  it('ignores a PR with the override label', () => {
    expect(check('fix(core): Do a thing', [src], [OVERRIDE_LABEL])).toBeUndefined();
  });
});

describe('checkFixPrHasTest', () => {
  it('fails the check for a fix PR without a test', async () => {
    const { github, core, run } = setup(checkFixPrHasTest, { title: 'fix(core): Do a thing' });
    github.paginate.mockResolvedValue([src]);
    await run();
    expect(core.setFailed).toHaveBeenCalledWith(expect.stringContaining(OVERRIDE_LABEL));
  });

  it('passes a fix PR with a test', async () => {
    const { github, core, run } = setup(checkFixPrHasTest, { title: 'fix(core): Do a thing' });
    github.paginate.mockResolvedValue([src, unitTest]);
    await run();
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});
