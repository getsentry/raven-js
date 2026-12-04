import { describe, expect, it } from 'vitest';

const { parseUploadSourcemapsArgs } = require('../../scripts/parseUploadSourcemapsArgs');

describe('parseUploadSourcemapsArgs', () => {
  it('applies the defaults', () => {
    expect(parseUploadSourcemapsArgs([])).toEqual({
      urlPrefix: '~/build/',
      buildPath: 'public/build',
      disableDebugIds: false,
      deleteAfterUpload: true,
    });
  });

  it('reads string options with a separate or an inline value', () => {
    expect(
      parseUploadSourcemapsArgs([
        '--upload-sourcemaps',
        '--release',
        '1.0.0',
        '--org=my-org',
        '--project',
        'my-project',
      ]),
    ).toMatchObject({ uploadSourcemaps: true, release: '1.0.0', org: 'my-org', project: 'my-project' });
  });

  it('accepts camelCase and kebab-case option names', () => {
    expect(parseUploadSourcemapsArgs(['--urlPrefix', '~/static/', '--build-path', 'build/client'])).toMatchObject({
      urlPrefix: '~/static/',
      buildPath: 'build/client',
    });
  });

  it.each([
    [['--deleteAfterUpload', 'false'], false],
    [['--deleteAfterUpload=false'], false],
    [['--no-deleteAfterUpload'], false],
    [['--delete-after-upload', 'false'], false],
    [['--deleteAfterUpload', 'true'], true],
    [['--deleteAfterUpload'], true],
  ])('reads `%s` as deleteAfterUpload: %s', (args, expected) => {
    expect(parseUploadSourcemapsArgs(args).deleteAfterUpload).toBe(expected);
  });

  it('does not treat the next option as the value of a boolean flag', () => {
    expect(parseUploadSourcemapsArgs(['--disableDebugIds', '--org', 'my-org'])).toMatchObject({
      disableDebugIds: true,
      org: 'my-org',
    });
  });

  it('ignores unknown options', () => {
    expect(parseUploadSourcemapsArgs(['--unknown', 'value', '--org', 'my-org'])).toMatchObject({ org: 'my-org' });
  });
});
