// Builds a React component with `reactComponentAnnotation` and prints the
// output path for test.ts to read.

// @ts-ignore -- subpath export resolved by Bun at runtime; the package
// tsconfig's node module resolution can't see `exports` subpaths.
import { sentryBunPlugin } from '@sentry/bun/plugin';
import { tmpdir } from 'os';
import { join } from 'path';

void (async () => {
  const outdir = join(tmpdir(), `sentry-bun-component-annotation-${process.pid}-${Date.now()}`);
  const result = await Bun.build({
    entrypoints: [join(__dirname, 'app.tsx')],
    outdir,
    sourcemap: 'linked',
    // The test only reads the bundle, so React is not installed.
    external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    plugins: [sentryBunPlugin({ telemetry: false, reactComponentAnnotation: { enabled: true } })],
  });

  const output = result.outputs.find(file => file.kind === 'entry-point');
  if (!result.success || !output) {
    // eslint-disable-next-line no-console
    console.error('BUILD_FAILED', result.logs);
    process.exit(1);
  }

  // eslint-disable-next-line no-console
  console.log(`BUILD_OK outfile=${output.path}`);
})();
