import { spawnSync } from 'child_process';
import { readFileSync, rmSync } from 'fs';
import { dirname, join } from 'path';
import { expect, it } from 'vitest';

const SUBPROCESS_TIMEOUT_MS = 60_000;

it(
  'annotates React components in a `bun build` with the plugin',
  () => {
    const build = spawnSync('bun', ['run', join(__dirname, 'build.ts')], {
      cwd: __dirname,
      encoding: 'utf8',
      timeout: SUBPROCESS_TIMEOUT_MS,
    });
    expect(build.status, `build failed:\nstderr:\n${build.stderr}\nstdout:\n${build.stdout}`).toBe(0);

    const outfile = build.stdout.match(/BUILD_OK outfile=(.+)/)?.[1]?.trim();
    expect(outfile, `no outfile in build output:\n${build.stdout}`).toBeTruthy();

    try {
      const bundle = readFileSync(outfile as string, 'utf8');
      expect(bundle).toContain('"data-sentry-component": "App"');
      expect(bundle).toContain('"data-sentry-source-file": "app.tsx"');

      // Bun gives the same debug ID to the bundle and its map.
      const debugId = bundle.match(/^\/\/# debugId=([0-9A-F]{32})$/m)?.[1];
      expect(debugId).toBeDefined();
      expect(JSON.parse(readFileSync(`${outfile}.map`, 'utf8')).debugId).toBe(debugId);
    } finally {
      if (outfile) {
        rmSync(dirname(outfile), { recursive: true, force: true });
      }
    }
  },
  SUBPROCESS_TIMEOUT_MS,
);
