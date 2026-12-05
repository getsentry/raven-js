import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type * as DebugIdUpload from '../../src/core/debug-id-upload';

const { uploadSpy } = vi.hoisted(() => ({ uploadSpy: vi.fn() }));

vi.mock('sentry', () => ({
  createSentrySDK: () => ({
    release: { create: vi.fn(), finalize: vi.fn(), 'set-commits': vi.fn(), deploy: vi.fn() },
    sourcemap: { upload: vi.fn(), inject: vi.fn() },
    run: vi.fn(),
  }),
}));

vi.mock('../../src/core/debug-id-upload', async importOriginal => ({
  ...(await importOriginal<typeof DebugIdUpload>()),
  createDebugIdUploadFunction: () => uploadSpy,
}));

import { sentryBunPlugin } from '../../src/bun';

const DEBUG_ID_MARKER = /sentry-dbid-([0-9a-f-]{36})/;
const PLACEHOLDER = 'sentry-bun-debug-id-placeholder-0000';
const BUN_DEBUG_ID = '0217B9855BFB77DF64756E2164756E21';
const UUID = '0217b985-5bfb-77df-6475-6e2164756e21';

type Output = { path: string; kind: string };
type OnEnd = (result: { success: boolean; outputs: Output[]; logs: unknown[] }) => Promise<void>;
type OnLoad = (args: { path: string }) => Promise<{ contents: string; loader: string } | undefined>;
type Config = {
  banner?: string;
  loader?: Record<string, string>;
  sourcemap?: string | boolean;
  define?: Record<string, string>;
  outdir?: string;
  target?: 'browser' | 'bun' | 'node';
  format?: 'esm' | 'cjs' | 'iife';
};

interface BunPlugin {
  name: string;
  setup: (build: {
    config?: Config;
    onLoad: (options: { filter: RegExp; namespace?: string }, cb: OnLoad) => void;
    onEnd: (cb: OnEnd) => void;
  }) => void;
}

function setupPlugin(plugin: BunPlugin, config: Config | undefined) {
  let onEnd: OnEnd | undefined;
  const onLoad = vi.fn<(options: { filter: RegExp; namespace?: string }, cb: OnLoad) => void>();
  plugin.setup({
    config,
    onLoad,
    onEnd: cb => {
      onEnd = cb;
    },
  });
  return {
    onEnd,
    onLoad,
    end: (outputs: Output[]) => onEnd!({ success: true, outputs, logs: [] }),
  };
}

describe('sentryBunPlugin', () => {
  let outDir: string;

  beforeEach(() => {
    uploadSpy.mockReset();
    uploadSpy.mockResolvedValue({ uploaded: true, uploadedSourceMapPaths: [] });
    outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-bun-plugin-'));
  });

  afterEach(() => {
    fs.rmSync(outDir, { recursive: true, force: true });
  });

  // Emulates what Bun writes for a bundle whose banner contains the snippet
  function writeBundle(name: string, banner: string, debugId: string | null = BUN_DEBUG_ID): string {
    const file = path.join(outDir, name);
    const debugIdComment = debugId ? `\n//# debugId=${debugId}\n` : '\n';
    fs.writeFileSync(file, `// @bun\n${banner}\nconsole.log(1);\n${debugIdComment}`);
    fs.writeFileSync(`${file}.map`, JSON.stringify({ version: 3, mappings: ';;AAAA', debugId }));
    return file;
  }

  it('returns a Bun plugin', () => {
    expect(sentryBunPlugin({ telemetry: false })).toEqual({ name: 'sentry-bun-plugin', setup: expect.any(Function) });
  });

  it('does nothing when Bun runs it as a runtime plugin, which has no build config', () => {
    const { onEnd } = setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, undefined);
    expect(onEnd).toBeUndefined();
  });

  it.each<Config>([{ target: 'bun' }, { target: 'node' }, { format: 'cjs' }])(
    'injects module versions into builds with %j',
    buildConfig => {
      const config: Config = { ...buildConfig };
      setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

      expect(config.define?.__SENTRY_SERVER_MODULES__).toContain('"@sentry/core"');
    },
  );

  it.each<Config>([{}, { target: 'browser' }, { format: 'esm' }, { target: 'browser', format: 'cjs' }])(
    'does not inject module versions into builds with %j',
    buildConfig => {
      const config: Config = { ...buildConfig };
      setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

      expect(config.define?.__SENTRY_SERVER_MODULES__).toBeUndefined();
    },
  );

  it('adds the debug ID snippet to the banner when Bun emits source maps', () => {
    const config: Config = { banner: '// existing', sourcemap: 'external', outdir: outDir };
    setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

    expect(config.banner).toMatch(/^\/\/ existing\n/);
    expect(config.banner).toContain(PLACEHOLDER);
  });

  it.each([undefined, 'none', false])('does not add the debug ID snippet when `sourcemap` is %s', sourcemap => {
    const config: Config = { sourcemap, outdir: outDir };
    setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

    expect(config.banner ?? '').not.toContain('sentry-dbid-');
  });

  it('does not add the debug ID snippet when Bun keeps the output in memory', () => {
    const config: Config = { sourcemap: 'external' };
    setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

    expect(config.banner ?? '').not.toContain('sentry-dbid-');
  });

  it('injects the release into the banner', () => {
    const config: Config = { outdir: outDir };
    setupPlugin(sentryBunPlugin({ telemetry: false, release: { name: '1.2.3' } }) as BunPlugin, config);

    expect(config.banner).toContain('SENTRY_RELEASE={id:"1.2.3"}');
  });

  it('defines the bundle size optimization flags', () => {
    const config: Config = { define: { FOO: '"bar"' }, outdir: outDir };
    setupPlugin(
      sentryBunPlugin({ telemetry: false, bundleSizeOptimizations: { excludeDebugStatements: true } }) as BunPlugin,
      config,
    );

    expect(config.define).toEqual({ FOO: '"bar"', __SENTRY_DEBUG__: 'false' });
  });

  it('stamps each emitted bundle with the debug ID Bun wrote into it', async () => {
    const config: Config = { sourcemap: 'external', outdir: outDir };
    const { end } = setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

    const entry = writeBundle('index.js', config.banner!);
    const chunk = writeBundle('chunk-abc.js', config.banner!, 'DC1E64A3985F409564756E2164756E21');
    const mapBefore = fs.readFileSync(`${entry}.map`, 'utf8');

    await end([
      { path: entry, kind: 'entry-point' },
      { path: chunk, kind: 'chunk' },
      { path: `${entry}.map`, kind: 'sourcemap' },
      { path: `${chunk}.map`, kind: 'sourcemap' },
    ]);

    const entrySource = fs.readFileSync(entry, 'utf8');
    expect(entrySource.match(DEBUG_ID_MARKER)?.[1]).toBe(UUID);
    expect(entrySource).toContain(`//# debugId=${BUN_DEBUG_ID}`);
    expect(entrySource.length).toBe(
      config.banner!.length + `// @bun\n\nconsole.log(1);\n\n//# debugId=${BUN_DEBUG_ID}\n`.length,
    );
    expect(fs.readFileSync(chunk, 'utf8').match(DEBUG_ID_MARKER)?.[1]).toBe('dc1e64a3-985f-4095-6475-6e2164756e21');
    expect(fs.readFileSync(`${entry}.map`, 'utf8')).toBe(mapBefore);
  });

  it('stamps a bundle that has a source map URL after the debug ID', async () => {
    const config: Config = { sourcemap: 'linked', outdir: outDir };
    const { end } = setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

    const entry = path.join(outDir, 'index.js');
    fs.writeFileSync(
      entry,
      `// @bun\n${config.banner}\nconsole.log(1);\n\n//# debugId=${BUN_DEBUG_ID}\n//# sourceMappingURL=index.js.map\n`,
    );

    await end([{ path: entry, kind: 'entry-point' }]);

    expect(fs.readFileSync(entry, 'utf8').match(DEBUG_ID_MARKER)?.[1]).toBe(UUID);
  });

  it('leaves a bundle without a Bun debug ID unchanged', async () => {
    const config: Config = { sourcemap: 'external', outdir: outDir };
    const { end } = setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

    const entry = writeBundle('index.js', config.banner!, null);
    const before = fs.readFileSync(entry, 'utf8');

    await end([{ path: entry, kind: 'entry-point' }]);

    expect(fs.readFileSync(entry, 'utf8')).toBe(before);
  });

  it('uploads the emitted bundles', async () => {
    const config: Config = { sourcemap: 'external', outdir: outDir };
    const { end } = setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, config);

    const entry = writeBundle('index.js', config.banner!);
    const chunk = writeBundle('chunk-abc.js', config.banner!);

    await end([
      { path: entry, kind: 'entry-point' },
      { path: chunk, kind: 'chunk' },
      { path: `${entry}.map`, kind: 'sourcemap' },
    ]);

    expect(uploadSpy).toHaveBeenCalledWith([entry, chunk]);
  });

  it('stamps but does not upload with `sourcemaps.disable: "disable-upload"`', async () => {
    const config: Config = { sourcemap: 'external', outdir: outDir };
    const { end } = setupPlugin(
      sentryBunPlugin({ telemetry: false, sourcemaps: { disable: 'disable-upload' } }) as BunPlugin,
      config,
    );

    const entry = writeBundle('index.js', config.banner!);

    await end([{ path: entry, kind: 'entry-point' }]);

    expect(fs.readFileSync(entry, 'utf8').match(DEBUG_ID_MARKER)?.[1]).toBe(UUID);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('stamps but does not upload with `sourcemaps.upload: false`', async () => {
    const config: Config = { sourcemap: 'external', outdir: outDir };
    const { end } = setupPlugin(
      sentryBunPlugin({ telemetry: false, sourcemaps: { upload: false } }) as BunPlugin,
      config,
    );

    const entry = writeBundle('index.js', config.banner!);

    await end([{ path: entry, kind: 'entry-point' }]);

    expect(fs.readFileSync(entry, 'utf8').match(DEBUG_ID_MARKER)?.[1]).toBe(UUID);
    expect(uploadSpy).not.toHaveBeenCalled();
  });

  it('does not inject or upload with `sourcemaps.injectDebugIds: false`', async () => {
    const config: Config = { sourcemap: 'external', outdir: outDir };
    const { end } = setupPlugin(
      sentryBunPlugin({ telemetry: false, sourcemaps: { injectDebugIds: false } }) as BunPlugin,
      config,
    );

    expect(config.banner ?? '').not.toContain('sentry-dbid-');

    await end([]);

    expect(uploadSpy).not.toHaveBeenCalled();
  });

  describe('source map deletion', () => {
    const uploadOptions = {
      telemetry: false,
      authToken: 't',
      org: 'o',
      project: 'p',
      release: { name: 'test-release', create: false, finalize: false },
    };

    function writeBuild(banner: string): { entry: string; outputs: Output[] } {
      const entry = writeBundle('index.js', banner);
      return {
        entry,
        outputs: [
          { path: entry, kind: 'entry-point' },
          { path: `${entry}.map`, kind: 'sourcemap' },
        ],
      };
    }

    it('turns on hidden source maps and deletes them after the upload when `sourcemap` is unset', async () => {
      const config: Config = { outdir: outDir };
      const { end } = setupPlugin(sentryBunPlugin(uploadOptions) as BunPlugin, config);

      expect(config.sourcemap).toBe('external');

      const { entry, outputs } = writeBuild(config.banner!);
      await end(outputs);

      expect(uploadSpy).toHaveBeenCalledWith([entry]);
      expect(fs.existsSync(`${entry}.map`)).toBe(false);
    });

    it('keeps the hidden source maps it turns on with `sourcemaps.delete: false`', async () => {
      const config: Config = { outdir: outDir };
      const { end } = setupPlugin(
        sentryBunPlugin({ ...uploadOptions, sourcemaps: { delete: false } }) as BunPlugin,
        config,
      );

      expect(config.sourcemap).toBe('external');

      const { entry, outputs } = writeBuild(config.banner!);
      await end(outputs);

      expect(fs.existsSync(`${entry}.map`)).toBe(true);
    });

    it('switches linked source maps to hidden ones and deletes them with `sourcemaps.delete: true`', async () => {
      const config: Config = { sourcemap: 'linked', outdir: outDir };
      const { end } = setupPlugin(
        sentryBunPlugin({ ...uploadOptions, sourcemaps: { delete: true } }) as BunPlugin,
        config,
      );

      expect(config.sourcemap).toBe('external');

      const { entry, outputs } = writeBuild(config.banner!);
      await end(outputs);

      expect(fs.existsSync(`${entry}.map`)).toBe(false);
    });

    it('deletes the source maps with `sourcemaps.delete: true` when no upload can run', async () => {
      const config: Config = { sourcemap: 'external', outdir: outDir };
      const { end } = setupPlugin(
        sentryBunPlugin({ telemetry: false, sourcemaps: { delete: true } }) as BunPlugin,
        config,
      );

      const { entry, outputs } = writeBuild(config.banner!);
      await end(outputs);

      expect(fs.existsSync(`${entry}.map`)).toBe(false);
    });

    it('deletes the source maps with `sourcemaps.delete: true` when the upload fails', async () => {
      uploadSpy.mockRejectedValue(new Error('upload failed'));
      const config: Config = { sourcemap: 'external', outdir: outDir };
      const { end } = setupPlugin(
        sentryBunPlugin({ ...uploadOptions, sourcemaps: { delete: true } }) as BunPlugin,
        config,
      );

      const { entry, outputs } = writeBuild(config.banner!);
      await expect(end(outputs)).rejects.toThrow('upload failed');

      expect(fs.existsSync(`${entry}.map`)).toBe(false);
    });

    it('keeps source maps the user turned on when `sourcemaps.delete` is unset', async () => {
      const config: Config = { sourcemap: 'linked', outdir: outDir };
      const { end } = setupPlugin(sentryBunPlugin(uploadOptions) as BunPlugin, config);

      expect(config.sourcemap).toBe('linked');

      const { entry, outputs } = writeBuild(config.banner!);
      await end(outputs);

      expect(fs.existsSync(`${entry}.map`)).toBe(true);
    });

    it('keeps the source maps the plugin turned on when the upload does not run', async () => {
      uploadSpy.mockResolvedValue({ uploaded: false, uploadedSourceMapPaths: [] });
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const config: Config = { outdir: outDir };
      const { end } = setupPlugin(sentryBunPlugin(uploadOptions) as BunPlugin, config);

      const { entry, outputs } = writeBuild(config.banner!);
      await end(outputs);

      expect(fs.existsSync(`${entry}.map`)).toBe(true);
      expect(error).toHaveBeenCalledWith(expect.stringContaining('stay in the build output'));
      error.mockRestore();
    });

    it('does not change the source map setting when Bun keeps the output in memory', () => {
      const config: Config = {};
      setupPlugin(sentryBunPlugin({ ...uploadOptions, sourcemaps: { delete: true } }) as BunPlugin, config);

      expect(config.sourcemap).toBeUndefined();
    });
  });

  describe('reactComponentAnnotation', () => {
    const COMPONENT = 'export function App() {\n  return <div>hello</div>;\n}\n';
    const ANNOTATED =
      'export function App() {\n  return <div data-sentry-component="App" data-sentry-source-file="App.tsx">hello</div>;\n}\n';

    function setupAnnotation(config: Config): { filter: RegExp; load: OnLoad } {
      const plugin = sentryBunPlugin({ telemetry: false, reactComponentAnnotation: { enabled: true } });
      const { onLoad } = setupPlugin(plugin as BunPlugin, config);

      expect(onLoad).toHaveBeenCalledWith({ filter: expect.any(RegExp), namespace: 'file' }, expect.any(Function));
      const [options, load] = onLoad.mock.lastCall!;
      return { filter: options.filter, load };
    }

    it('loads JSX and TSX files', () => {
      const { filter } = setupAnnotation({});

      expect(['/src/App.jsx', '/src/App.tsx'].every(file => filter.test(file))).toBe(true);
      expect(filter.test('/src/index.ts')).toBe(false);
    });

    // Bun does not read the map of a module, so there is no map comment.
    it('gives Bun the annotated code', async () => {
      const file = path.join(outDir, 'App.tsx');
      fs.writeFileSync(file, COMPONENT);

      await expect(setupAnnotation({}).load({ path: file })).resolves.toEqual({ contents: ANNOTATED, loader: 'tsx' });
    });

    it('leaves a file to Bun when nothing changes', async () => {
      const file = path.join(outDir, 'plain.tsx');
      fs.writeFileSync(file, 'export const answer = 42;\n');

      await expect(setupAnnotation({}).load({ path: file })).resolves.toBeUndefined();
    });

    it('leaves a file that the build loads as text', async () => {
      const file = path.join(outDir, 'App.tsx');
      fs.writeFileSync(file, COMPONENT);

      await expect(setupAnnotation({ loader: { '.tsx': 'text' } }).load({ path: file })).resolves.toBeUndefined();
    });

    it('does not load files when the option is not set', () => {
      const { onLoad } = setupPlugin(sentryBunPlugin({ telemetry: false }) as BunPlugin, {});

      expect(onLoad).not.toHaveBeenCalled();
    });
  });

  it('does not inject or upload with `sourcemaps.disable: true`', async () => {
    const config: Config = { sourcemap: 'external', outdir: outDir };
    const { end } = setupPlugin(
      sentryBunPlugin({ telemetry: false, sourcemaps: { disable: true } }) as BunPlugin,
      config,
    );

    expect(config.banner ?? '').not.toContain('sentry-dbid-');

    await end([]);

    expect(uploadSpy).not.toHaveBeenCalled();
  });
});
