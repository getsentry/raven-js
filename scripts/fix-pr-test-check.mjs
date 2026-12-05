export const OVERRIDE_LABEL = 'Accept Missing Test';

// `fix(deps)` PRs that only bump a dependency have nothing to test here.
const FIX_TITLE = /^fix(\((?!deps\))[^)]*\))?!?:/;
const SOURCE_FILE = /^packages\/[^/]+\/src\//;
const TEST_FILE = /(^dev-packages\/|\/(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$)/;

/**
 * Returns why a PR needs a test, or undefined when it does not: a `fix`
 * PR that changes SDK source but adds or changes no test.
 */
export function missingTestReason({ title, labels, files }) {
  if (!FIX_TITLE.test(title) || labels.includes(OVERRIDE_LABEL)) {
    return undefined;
  }
  const changed = files.filter(file => file.status !== 'removed').map(file => file.filename);
  if (!changed.some(name => SOURCE_FILE.test(name)) || changed.some(name => TEST_FILE.test(name))) {
    return undefined;
  }
  return (
    'This `fix` PR changes SDK source but no test. Add a unit, integration or E2E test that fails ' +
    `without the fix, or add the "${OVERRIDE_LABEL}" label and explain in the PR why no test is possible.`
  );
}

export async function checkFixPrHasTest({ github, context, core }) {
  const { owner, repo } = context.repo;
  const pull_number = context.payload.pull_request.number;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number });
  const files = await github.paginate(github.rest.pulls.listFiles, { owner, repo, pull_number, per_page: 100 });
  const reason = missingTestReason({ title: pr.title, labels: pr.labels.map(label => label.name), files });
  if (reason) {
    core.setFailed(reason);
  }
}
