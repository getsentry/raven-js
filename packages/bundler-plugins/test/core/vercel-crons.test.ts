import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readVercelCronsJson } from '../../src/core/vercel-crons';

describe('readVercelCronsJson', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-vercel-crons-'));
    vi.stubEnv('VERCEL', '1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  function writeVercelJson(contents: string): void {
    fs.writeFileSync(path.join(rootDir, 'vercel.json'), contents);
  }

  it('returns the JSON of the cron jobs', () => {
    writeVercelJson(
      JSON.stringify({
        framework: 'sveltekit',
        crons: [
          { path: '/api/cron/cleanup', schedule: '0 5 * * *' },
          { path: '/api/cron/report?format=csv', schedule: '*/15 * * * *' },
        ],
      }),
    );

    expect(readVercelCronsJson(rootDir)).toBe(
      '[{"path":"/api/cron/cleanup","schedule":"0 5 * * *"},{"path":"/api/cron/report?format=csv","schedule":"*/15 * * * *"}]',
    );
  });

  it('returns undefined when the build does not run on Vercel', () => {
    vi.stubEnv('VERCEL', '');
    writeVercelJson(JSON.stringify({ crons: [{ path: '/api/cron/cleanup', schedule: '0 5 * * *' }] }));

    expect(readVercelCronsJson(rootDir)).toBeUndefined();
  });

  it.each([
    ['without a crons array', JSON.stringify({ framework: 'sveltekit' })],
    ['with an empty crons array', JSON.stringify({ crons: [] })],
    ['with crons that are no array', JSON.stringify({ crons: { path: '/api/cron/cleanup' } })],
  ])('returns undefined for a vercel.json %s', (_, contents) => {
    writeVercelJson(contents);

    expect(readVercelCronsJson(rootDir)).toBeUndefined();
  });

  it('returns undefined without a warning when there is no vercel.json', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(readVercelCronsJson(rootDir)).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns and returns undefined for a vercel.json that is no valid JSON', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeVercelJson('{ "crons": [');

    expect(readVercelCronsJson(rootDir)).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[Sentry] Could not read the cron jobs of vercel.json. Vercel Cron Jobs are not monitored.',
      expect.any(SyntaxError),
    );
  });
});
