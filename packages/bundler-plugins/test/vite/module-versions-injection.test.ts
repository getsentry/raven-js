import * as fs from 'fs';
import * as path from 'path';
import { build, createBuilder } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sentryVitePlugin } from '../../src/vite';
import { createModuleVersionsProject, INJECTED_MODULES, runAndReadModules } from '../utils/module-versions-project';

describe('module versions injection (vite)', () => {
  let root: string;

  beforeEach(() => {
    root = createModuleVersionsProject();
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function plugins(): ReturnType<typeof sentryVitePlugin> {
    return sentryVitePlugin({ telemetry: false, silent: true, release: { create: false } });
  }

  function readJs(dir: string): string {
    return fs
      .readdirSync(dir)
      .filter(file => file.endsWith('.js') || file.endsWith('.mjs'))
      .map(file => fs.readFileSync(path.join(dir, file), 'utf8'))
      .join('\n');
  }

  it('injects into SSR builds', async () => {
    const outDir = path.join(root, 'dist');
    await build({
      configFile: false,
      logLevel: 'silent',
      root,
      plugins: plugins(),
      build: { outDir, ssr: path.join(root, 'entry.js'), minify: false, rollupOptions: { output: { format: 'cjs' } } },
    });

    expect(runAndReadModules(readJs(outDir))).toEqual(INJECTED_MODULES);
  });

  it('injects into a bundled SDK, and leaves an external one to read `node_modules` at runtime', async () => {
    const sdkDir = path.join(root, 'node_modules', 'sdk');
    fs.mkdirSync(sdkDir);
    fs.writeFileSync(
      path.join(sdkDir, 'package.json'),
      JSON.stringify({ name: 'sdk', version: '1.0.0', main: 'index.js' }),
    );
    fs.renameSync(path.join(root, 'entry.js'), path.join(sdkDir, 'index.js'));
    fs.writeFileSync(path.join(root, 'entry.js'), "import 'sdk';\n");

    async function buildSsr(noExternal: boolean): Promise<string> {
      const outDir = path.join(root, noExternal ? 'dist-bundled' : 'dist-external');
      await build({
        configFile: false,
        logLevel: 'silent',
        root,
        plugins: plugins(),
        ssr: noExternal ? { noExternal: true } : undefined,
        build: {
          outDir,
          ssr: path.join(root, 'entry.js'),
          minify: false,
          rollupOptions: { output: { format: 'cjs' } },
        },
      });
      return readJs(outDir);
    }

    expect(runAndReadModules(await buildSsr(true))).toEqual(INJECTED_MODULES);
    const external = await buildSsr(false);
    expect(external).toContain('require("sdk")');
    expect(external).not.toContain('"installed"');
  });

  it('does not inject into client builds', async () => {
    const outDir = path.join(root, 'dist');
    await build({
      configFile: false,
      logLevel: 'silent',
      root,
      plugins: plugins(),
      build: { outDir, lib: { entry: path.join(root, 'entry.js'), formats: ['es'] }, minify: false },
    });

    expect(runAndReadModules(readJs(outDir))).toBeUndefined();
  });

  it('injects only into environments with the server consumer', async () => {
    const clientOutDir = path.join(root, 'dist', 'client');
    const serverOutDir = path.join(root, 'dist', 'server');
    const builder = await createBuilder({
      configFile: false,
      logLevel: 'silent',
      root,
      plugins: plugins(),
      environments: {
        client: {
          build: { outDir: clientOutDir, rollupOptions: { input: path.join(root, 'entry.js') }, minify: false },
        },
        ssr: {
          build: {
            outDir: serverOutDir,
            ssr: path.join(root, 'entry.js'),
            minify: false,
            rollupOptions: { output: { format: 'cjs' } },
          },
        },
      },
    });
    await builder.buildApp();

    expect(runAndReadModules(readJs(path.join(clientOutDir, 'assets')))).toBeUndefined();
    expect(runAndReadModules(readJs(serverOutDir))).toEqual(INJECTED_MODULES);
  });

  // Vite before 6 has no environments: hooks get no `this.environment`, and SSR builds set `build.ssr` instead.
  it.each([
    { label: 'injects into SSR builds', ssr: 'entry.js', expected: INJECTED_MODULES },
    { label: 'does not inject into client builds', ssr: undefined, expected: undefined },
  ])('$label without environments (Vite 5)', ({ ssr, expected }) => {
    type ModuleVersionsPlugin = {
      configResolved: (config: { root: string; build: { ssr?: string } }) => void;
      transform: { handler: (this: object, code: string) => { code: string } | null };
    };
    const plugin = plugins().find(p => p.name === 'sentry-vite-module-versions') as unknown as ModuleVersionsPlugin;
    const code = fs.readFileSync(path.join(root, 'entry.js'), 'utf8');

    plugin.configResolved({ root, build: { ssr } });
    const result = plugin.transform.handler.call({}, code);

    expect(runAndReadModules(result?.code ?? code)).toEqual(expected);
  });
});
