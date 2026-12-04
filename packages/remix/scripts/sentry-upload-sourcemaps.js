#!/usr/bin/env node
const { createRelease } = require('./createRelease');
const { injectDebugId } = require('./injectDebugId');
const { parseUploadSourcemapsArgs } = require('./parseUploadSourcemapsArgs');

const HELP = `Usage: npx @sentry/remix --upload-sourcemaps
  [--release RELEASE]
  [--org ORG]
  [--project PROJECT]
  [--url URL]
  [--urlPrefix URL_PREFIX]
  [--buildPath BUILD_PATH]
  [--disableDebugIds true|false]
  [--deleteAfterUpload true|false]

This CLI tool will upload sourcemaps to Sentry for the given release.
It has defaults for URL prefix and build path for Remix builds, but you can override them.

Vite-based Remix apps should use \`sentryRemixVitePlugin()\` from \`@sentry/remix/vite\` instead,
which injects debug IDs and uploads source maps as part of the build. Running both injects a
second debug ID per chunk, which breaks source map resolution.

If you need a more advanced configuration, you can use \`sentry-cli\` instead.
https://github.com/getsentry/sentry-cli

Options:
  --help               Show help
  --upload-sourcemaps  Specifies the upload sourcemaps command. Recommended for forward compatibility.
  --release            The release number
                       If not provided, a new release id will be determined by Sentry CLI's \`propose-version\`.
                       See: https://docs.sentry.io/product/releases/suspect-commits/#using-the-cli
  --org                The Sentry organization slug
  --project            The Sentry project slug
  --url                The Sentry server URL
  --urlPrefix          URL prefix to add to the beginning of all filenames (default: "~/build/")
  --buildPath          The path to the build directory (default: "public/build")
  --disableDebugIds    Disable the injection and upload of debug ids (default: false)
  --deleteAfterUpload  Delete sourcemaps after uploading (default: true)
`;

const argv = parseUploadSourcemapsArgs(process.argv.slice(2));

if (argv.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

if (!argv.uploadSourcemaps) {
  process.stderr.write(
    '[Sentry] Warning: Calling this script without --upload-sourcemaps is deprecated. Use: `npx @sentry/remix --upload-sourcemaps`\n',
  );
}

// eslint-disable-next-line no-console
(async () => {
  if (!argv.disableDebugIds) {
    await injectDebugId(argv.buildPath);
  }

  await createRelease(argv, argv.urlPrefix, argv.buildPath);
})().catch(error => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
