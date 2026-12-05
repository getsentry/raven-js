import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as esbuild from 'esbuild';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sentryEsbuildPlugin } from '../../src/esbuild';

const APP = [
  "import { Title } from './Title';",
  '',
  'export function App() {',
  '  return (',
  '    <main>',
  '      <Title />',
  '    </main>',
  '  );',
  '}',
  '',
].join('\n');
const TITLE = 'export function Title(): JSX.Element {\n  return <h1>hello</h1>;\n}\n';

describe('reactComponentAnnotation (esbuild)', () => {
  let tmpDir: string;
  let outDir: string;

  beforeEach(() => {
    // esbuild resolves symlinks, and the paths in the source map show it.
    tmpDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'sentry-esbuild-annotation-'));
    outDir = path.join(tmpDir, 'dist');
    fs.writeFileSync(path.join(tmpDir, 'App.jsx'), APP);
    fs.writeFileSync(path.join(tmpDir, 'Title.tsx'), TITLE);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function build(
    sentryOptions: Parameters<typeof sentryEsbuildPlugin>[0],
    esbuildOptions: esbuild.BuildOptions = {},
  ): Promise<string> {
    await esbuild.build({
      entryPoints: [path.join(tmpDir, 'App.jsx')],
      bundle: true,
      format: 'esm',
      external: ['react', 'react/jsx-runtime'],
      jsx: 'automatic',
      sourcemap: true,
      outdir: outDir,
      absWorkingDir: tmpDir,
      ...esbuildOptions,
      plugins: [
        ...(esbuildOptions.plugins ?? []),
        sentryEsbuildPlugin({ telemetry: false, sourcemaps: { upload: false }, ...sentryOptions }),
      ],
    });
    return fs.readFileSync(path.join(outDir, 'App.js'), 'utf8');
  }

  it('annotates the components of JSX and TSX files', async () => {
    const bundle = await build({ reactComponentAnnotation: { enabled: true } });

    expect(bundle).toContain('"data-sentry-component": "App", "data-sentry-source-file": "App.jsx"');
    expect(bundle).toContain('"data-sentry-component": "Title", "data-sentry-source-file": "Title.tsx"');
  });

  it('does not annotate when the option is not set', async () => {
    const bundle = await build({});

    expect(bundle).not.toContain('data-sentry-');
  });

  it('does not annotate ignored components', async () => {
    const bundle = await build({ reactComponentAnnotation: { enabled: true, ignoredComponents: ['Title'] } });

    expect(bundle).toContain('"data-sentry-component": "App"');
    expect(bundle).not.toContain('"data-sentry-component": "Title"');
  });

  it('still injects a debug ID when the entry point is annotated', async () => {
    const bundle = await build({ reactComponentAnnotation: { enabled: true } });

    expect(bundle).toMatch(/sentry-dbid-[0-9a-f-]{36}/);
  });

  it('maps the annotated code to the original sources', async () => {
    await build({ reactComponentAnnotation: { enabled: true } });

    const map = JSON.parse(fs.readFileSync(path.join(outDir, 'App.js.map'), 'utf8')) as {
      sources: string[];
      sourcesContent: string[];
    };
    expect(map.sourcesContent[map.sources.indexOf('../App.jsx')]).toBe(APP);
    expect(map.sourcesContent[map.sources.indexOf('../Title.tsx')]).toBe(TITLE);
  });

  it('leaves a file that the build loads as text', async () => {
    fs.writeFileSync(path.join(tmpDir, 'App.jsx'), "import source from './Title';\nexport default source;\n");

    const bundle = await build({ reactComponentAnnotation: { enabled: true } }, { loader: { '.tsx': 'text' } });

    expect(bundle).toContain(JSON.stringify(TITLE));
    expect(bundle).not.toContain('data-sentry-');
  });

  it('leaves a file to the plugin that loads it first', async () => {
    const other: esbuild.Plugin = {
      name: 'other',
      setup({ onLoad }) {
        onLoad({ filter: /Title\.tsx$/ }, () => ({
          contents: 'export const Title = () => <h2>other</h2>;',
          loader: 'tsx',
        }));
      },
    };

    const bundle = await build({ reactComponentAnnotation: { enabled: true } }, { plugins: [other] });

    expect(bundle).toContain('"data-sentry-component": "App"');
    expect(bundle).toContain('"other"');
    expect(bundle).not.toContain('"data-sentry-component": "Title"');
  });
});
