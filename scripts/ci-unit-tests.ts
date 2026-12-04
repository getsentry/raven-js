import * as childProcess from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const UNIT_TEST_ENV = process.env.UNIT_TEST_ENV as 'node' | 'browser' | undefined;
const RUN_AFFECTED = process.argv.includes('--affected');
const BUILD_ONLY = process.argv.includes('--build-only');
const UNIT_TEST_SHARD = process.env.UNIT_TEST_SHARD;

// These packages are tested separately in CI, so no need to run them here
const DEFAULT_SKIP_PACKAGES = ['@sentry/bun', '@sentry/deno'];

// All other packages are run for multiple node versions
const BROWSER_TEST_PACKAGES = [
  '@sentry/ember',
  '@sentry/browser',
  '@sentry/vue',
  '@sentry/react',
  '@sentry/angular',
  '@sentry/solid',
  '@sentry/svelte',
  '@sentry/browser-utils',
  '@sentry/replay',
  '@sentry/replay-canvas',
  '@sentry-internal/replay-worker',
  '@sentry/feedback',
  '@sentry-internal/bundler-tests',
  '@sentry/wasm',
];

function getWorkspacePaths(): string[] {
  const { workspaces }: { workspaces: string[] } = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf-8'),
  );
  return workspaces;
}

function getAllPackages(): string[] {
  return getWorkspacePaths().map(workspacePath => {
    const { name }: { name: string } = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), workspacePath, 'package.json'), 'utf-8'),
    );
    return name;
  });
}

/**
 * Vitest 5 needs Node.js 22.12 or newer. The SDK still supports older versions, so their unit tests run on Vitest 4,
 * which the root package.json installs as `vitest-4`.
 */
function needsVitest4(): boolean {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  return major < 22 || (major === 22 && minor < 12);
}

/**
 * Points every `vitest` bin of the workspace at Vitest 4, so `pnpm run test` in each package runs it.
 * Returns a function that restores the original bins.
 */
function useVitest4(): () => void {
  const vitest4 = path.join(process.cwd(), 'node_modules', 'vitest-4', 'vitest.mjs');
  const bins = ['.', ...getWorkspacePaths()]
    .map(workspacePath => path.join(process.cwd(), workspacePath, 'node_modules', '.bin', 'vitest'))
    .filter(bin => fs.existsSync(bin));

  const originals = new Map(bins.map(bin => [bin, fs.readFileSync(bin)]));
  for (const bin of bins) {
    fs.writeFileSync(bin, `#!/bin/sh\nexec node ${JSON.stringify(vitest4)} "$@"\n`);
  }

  return () => {
    originals.forEach((content, bin) => fs.writeFileSync(bin, content));
  };
}

/**
 * Run the tests, accounting for compatibility problems in older versions of Node.
 */
function runTests(): void {
  const ignores = new Set<string>(DEFAULT_SKIP_PACKAGES);

  const packages = getAllPackages();

  if (UNIT_TEST_ENV === 'browser') {
    // Since we cannot "include" for affected mode, we instead exclude all other packages
    packages.forEach(pkg => {
      if (!BROWSER_TEST_PACKAGES.includes(pkg)) {
        ignores.add(pkg);
      }
    });
  } else if (UNIT_TEST_ENV === 'node') {
    BROWSER_TEST_PACKAGES.forEach(pkg => ignores.add(pkg));
  }

  if (UNIT_TEST_SHARD) {
    if (UNIT_TEST_SHARD !== '1' && UNIT_TEST_SHARD !== '2') {
      throw new Error(`Invalid unit-test shard: ${UNIT_TEST_SHARD}`);
    }

    packages
      .filter(pkg => !ignores.has(pkg))
      .sort()
      .forEach((pkg, index) => {
        if (index % 2 !== Number(UNIT_TEST_SHARD) - 1) {
          ignores.add(pkg);
        }
      });
  }

  const restoreVitest = !BUILD_ONLY && needsVitest4() ? useVitest4() : undefined;
  try {
    if (RUN_AFFECTED) {
      runAffectedTests(ignores);
    } else {
      runAllTests(ignores);
    }
  } finally {
    restoreVitest?.();
  }
}

/**
 * Run the given shell command, piping the shell process's `stdin`, `stdout`, and `stderr` to that of the current
 * process. Returns contents of `stdout`.
 */
function run(cmd: string, options?: childProcess.ExecSyncOptions): void {
  childProcess.execSync(cmd, { stdio: 'inherit', ...options });
}

/**
 * Run tests, ignoring the given packages
 */
function runAllTests(ignorePackages: Set<string>): void {
  const excludeFlags = Array.from(ignorePackages)
    .map(dep => `--exclude="${dep}"`)
    .join(' ');

  run(
    BUILD_ONLY
      ? `pnpm exec nx run-many -t build:transpile build:types ${excludeFlags}`
      : `pnpm run test ${excludeFlags}`,
  );
}

/**
 * Run affected tests, ignoring the given packages
 */
function runAffectedTests(ignorePackages: Set<string>): void {
  const additionalArgs = process.argv
    .slice(2)
    .filter(arg => arg !== '--affected' && arg !== '--build-only')
    .join(' ');

  const excludeFlags = Array.from(ignorePackages)
    .map(dep => `--exclude="${dep}"`)
    .join(' ');

  run(
    BUILD_ONLY
      ? `pnpm exec nx affected -t build:transpile build:types ${excludeFlags} ${additionalArgs}`
      : `pnpm run test:pr ${excludeFlags} ${additionalArgs}`,
  );
}

runTests();
