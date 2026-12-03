import { describe, expect, it, vi } from 'vitest';

import { collectReport, renderReport } from './weekly-flaky-tests.mjs';

const REPOSITORY_URL = 'https://github.com/getsentry/sentry-javascript';
const context = { repo: { owner: 'getsentry', repo: 'sentry-javascript' }, serverUrl: 'https://github.com', runId: 99 };
const now = new Date('2026-11-16T06:00:00Z');

const jobTimeout = {
  annotation_level: 'failure',
  path: '.github',
  message: 'The job has exceeded the maximum execution time of 15m0s',
};
const processExit = { annotation_level: 'failure', path: '.github', message: 'Process completed with exit code 1.' };

function job(id, name, conclusion, steps) {
  return {
    id,
    name,
    conclusion,
    check_run_url: `https://api.github.com/repos/getsentry/sentry-javascript/check-runs/${id}`,
    html_url: `${REPOSITORY_URL}/actions/runs/7/job/${id}`,
    steps: steps.map(([stepName, stepConclusion]) => ({ name: stepName, conclusion: stepConclusion })),
  };
}

function collect(jobs, annotationsByJob, runs = [{ id: 7, event: 'push', conclusion: 'failure', run_attempt: 1 }]) {
  const github = {
    rest: {
      actions: { listWorkflowRuns: vi.fn(), listJobsForWorkflowRun: vi.fn() },
      checks: { listAnnotations: vi.fn() },
    },
    paginate: vi.fn(async (method, params) => {
      if (method === github.rest.actions.listWorkflowRuns) {
        return runs;
      }
      if (method === github.rest.actions.listJobsForWorkflowRun) {
        return typeof jobs === 'function' ? jobs(params.run_id) : jobs;
      }
      const annotations = annotationsByJob[params.check_run_id] ?? [];
      if (annotations instanceof Error) {
        throw annotations;
      }
      return annotations;
    }),
  };
  return collectReport({ github, context, core: { info: vi.fn() }, now });
}

describe('collectReport', () => {
  it('continues collecting other runs when fetching jobs fails', async () => {
    const report = await collect(
      runId => {
        if (runId === 7) {
          throw new Error('Server Error');
        }
        return [job(11, 'Lint', 'failure', [['Lint source files', 'failure']])];
      },
      { 11: [processExit] },
      [
        { id: 7, event: 'push', conclusion: 'failure', run_attempt: 1 },
        { id: 8, event: 'push', conclusion: 'failure', run_attempt: 1 },
      ],
    );

    expect(report.warnings).toEqual(['Jobs unavailable for run 7: Server Error. Report is incomplete.']);
    expect(report.failedJobs).toBe(1);
    expect(report.unavailableRuns).toBe(1);
    expect(report.unavailableJobs).toBe(0);
    expect(renderReport(report, context)).toContain(
      'Missing data: jobs for 1 CI run; annotations for 0 jobs. Failure counts exclude this data.',
    );
    expect(report.steps).toEqual([
      {
        family: 'Lint',
        name: 'Lint source files',
        outcome: 'failed',
        runs: new Map([[8, `${REPOSITORY_URL}/actions/runs/7/job/11`]]),
      },
    ]);
  });

  it('continues collecting other jobs when fetching annotations fails', async () => {
    const report = await collect(
      [
        job(11, 'Lint', 'failure', [['Lint source files', 'failure']]),
        job(12, 'Build', 'failure', [['Build packages', 'failure']]),
      ],
      { 11: new Error('Server Error'), 12: [processExit] },
    );

    expect(report.warnings).toEqual([
      'Annotations unavailable for job 11 in run 7: Server Error. Report is incomplete.',
    ]);
    expect(report.failedJobs).toBe(1);
    expect(report.unavailableRuns).toBe(0);
    expect(report.unavailableJobs).toBe(1);
    expect(renderReport(report, context)).toContain(
      'Missing data: jobs for 0 CI runs; annotations for 1 job. Failure counts exclude this data.',
    );
    expect(report.steps).toEqual([
      {
        family: 'Build',
        name: 'Build packages',
        outcome: 'failed',
        runs: new Map([[7, `${REPOSITORY_URL}/actions/runs/7/job/12`]]),
      },
    ]);
  });

  it('reports the failed step of a job that failed outside a test', async () => {
    const report = await collect(
      [
        job(11, 'Bun Unit Tests', 'failure', [
          ['Set up Bun', 'failure'],
          ['Run tests', 'skipped'],
        ]),
      ],
      { 11: [processExit] },
    );

    expect(report.steps).toEqual([
      {
        family: 'Bun Unit Tests',
        name: 'Set up Bun',
        outcome: 'failed',
        runs: new Map([[7, `${REPOSITORY_URL}/actions/runs/7/job/11`]]),
      },
    ]);
    expect(report.tests).toEqual([]);
  });

  it('reports a job that reached its time limit as timed out', async () => {
    const report = await collect(
      [
        job(12, 'Playwright esm chromium Tests', 'cancelled', [
          ['Restore caches', 'success'],
          ['Install Playwright', 'cancelled'],
          ['Run Playwright tests', 'cancelled'],
        ]),
      ],
      { 12: [jobTimeout] },
    );

    expect(report.steps).toEqual([
      {
        family: 'Playwright Tests',
        name: 'Install Playwright',
        outcome: 'timed out',
        runs: new Map([[7, `${REPOSITORY_URL}/actions/runs/7/job/12`]]),
      },
    ]);
  });

  it('ignores a cancelled job that did not time out', async () => {
    const report = await collect([job(13, 'Lint', 'cancelled', [['Lint source files', 'cancelled']])], {
      13: [{ annotation_level: 'failure', path: '.github', message: 'The operation was canceled.' }],
    });

    expect(report.steps).toEqual([]);
    expect(report.failedJobs).toBe(0);
  });
});
