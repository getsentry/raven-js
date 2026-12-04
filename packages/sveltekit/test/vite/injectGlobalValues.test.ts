import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Plugin } from 'vite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGlobalValueInjectionCode, VIRTUAL_GLOBAL_VALUES_FILE } from '../../src/vite/injectGlobalValues';
import { sentrySvelteKit } from '../../src/vite/sentryVitePlugins';

describe('getGlobalValueInjectionCode', () => {
  it('returns code that injects values into the global object', () => {
    const injectionCode = getGlobalValueInjectionCode({
      __sentry_sveltekit_output_dir: '.svelte-kit/output',
    });

    expect(injectionCode).toMatchInlineSnapshot(`
      "globalThis["__sentry_sveltekit_output_dir"] = ".svelte-kit/output";
      "
    `);

    // Check that the code above is in fact valid and works as expected
    // The return value of eval here is the value of the last expression in the code
    eval(injectionCode);
    expect(globalThis.__sentry_sveltekit_output_dir).toEqual('.svelte-kit/output');

    delete globalThis.__sentry_sveltekit_output_dir;
  });

  it('returns empty string if no values are passed', () => {
    expect(getGlobalValueInjectionCode({})).toEqual('');
  });
});

function getGlobalValuesPlugin(plugins: Plugin[]): Plugin {
  return plugins.find(plugin => plugin.name === 'sentry-sveltekit-global-values-injection-plugin')!;
}

/** SvelteKit resolves config paths against the cwd before exposing them, so fixtures must be absolute. */
function fromCwd(...segments: string[]): string {
  return path.join(process.cwd(), ...segments);
}

describe('global values injection plugin', () => {
  // Exercises the whole chain: the SvelteKit Vite plugin's `api.options` -> kit config resolver ->
  // adapter detection -> adapter output dir + hooks file.
  async function getPluginsForKitConfig(kitConfigOptions: unknown): Promise<Plugin[]> {
    const plugins = await sentrySvelteKit({ autoUploadSourceMaps: true, autoInstrument: false });

    const resolver = plugins.find(plugin => plugin.name === 'sentry-sveltekit-kit-config-resolver')!;
    // @ts-expect-error this hook exists and is callable
    resolver.config({
      plugins: [{ name: 'vite-plugin-sveltekit-setup', api: { options: kitConfigOptions } }],
    });

    return plugins;
  }

  const nodeAdapterWithCustomOutDir = {
    name: '@sveltejs/adapter-node',
    adapt: (builder: { writeClient: (dest: string) => void }) => {
      builder.writeClient('custom-build/client');
    },
  };

  it("injects the adapter's custom output directory", async () => {
    const plugins = await getPluginsForKitConfig({ adapter: nodeAdapterWithCustomOutDir });

    // @ts-expect-error this hook exists and is callable
    const result = await getGlobalValuesPlugin(plugins).load(VIRTUAL_GLOBAL_VALUES_FILE);

    expect(result.code).toContain('globalThis["__sentry_sveltekit_output_dir"] = "custom-build";');
  });

  it('injects into a custom server hooks file', async () => {
    const plugins = await getPluginsForKitConfig({
      adapter: nodeAdapterWithCustomOutDir,
      files: { hooks: { server: fromCwd('src/my-hooks.server') } },
    });
    const plugin = getGlobalValuesPlugin(plugins);

    // @ts-expect-error this hook exists and is callable
    const customHooksResult = await plugin.transform('const a = 1;', `${fromCwd('src/my-hooks.server')}.ts`);
    // @ts-expect-error this hook exists and is callable
    const defaultHooksResult = await plugin.transform('const a = 1;', `${fromCwd('src/hooks.server')}.ts`);

    expect(customHooksResult.code).toContain(VIRTUAL_GLOBAL_VALUES_FILE);
    expect(defaultHooksResult).toBeNull();
  });

  // SvelteKit always populates `files.hooks.server` in the config it exposes, and as an absolute
  // path. Injecting the global values depends on that path still matching the Vite module id.
  it('injects into the default server hooks file that SvelteKit resolves for us', async () => {
    const plugins = await getPluginsForKitConfig({
      adapter: nodeAdapterWithCustomOutDir,
      files: { hooks: { client: fromCwd('src/hooks.client'), server: fromCwd('src/hooks.server') } },
    });

    // @ts-expect-error this hook exists and is callable
    const result = await getGlobalValuesPlugin(plugins).transform('const a = 1;', `${fromCwd('src/hooks.server')}.ts`);

    expect(result.code).toContain(VIRTUAL_GLOBAL_VALUES_FILE);
  });

  // The injected value is matched against stack frames at runtime, on a machine that generally
  // isn't the machine that built the app - an absolute build-time path would never match.
  it('injects a project-relative output directory', async () => {
    const plugins = await getPluginsForKitConfig({ outDir: fromCwd('.svelte-kit') });

    // @ts-expect-error this hook exists and is callable
    const result = await getGlobalValuesPlugin(plugins).load(VIRTUAL_GLOBAL_VALUES_FILE);

    expect(result.code).toContain('globalThis["__sentry_sveltekit_output_dir"] = ".svelte-kit/output";');
  });

  it('falls back to the default output directory if the config has no adapter', async () => {
    const plugins = await getPluginsForKitConfig({});

    // @ts-expect-error this hook exists and is callable
    const result = await getGlobalValuesPlugin(plugins).load(VIRTUAL_GLOBAL_VALUES_FILE);

    expect(result.code).toContain('globalThis["__sentry_sveltekit_output_dir"]');
  });
});

describe('Vercel cron jobs injection', () => {
  let rootDir: string;

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sentry-sveltekit-vercel-'));
    fs.writeFileSync(
      path.join(rootDir, 'vercel.json'),
      JSON.stringify({ crons: [{ path: '/api/cron/cleanup', schedule: '0 5 * * *' }] }),
    );
    vi.stubEnv('VERCEL', '1');
    vi.spyOn(process, 'cwd').mockReturnValue(rootDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  async function getResolvedPlugins(options: Parameters<typeof sentrySvelteKit>[0]): Promise<Plugin[]> {
    const plugins = await sentrySvelteKit({ autoInstrument: false, ...options });

    const resolver = plugins.find(plugin => plugin.name === 'sentry-sveltekit-kit-config-resolver')!;
    // @ts-expect-error this hook exists and is callable
    resolver.config({ plugins: [{ name: 'vite-plugin-sveltekit-setup', api: { options: {} } }] });

    return plugins;
  }

  it('injects only the cron jobs of vercel.json when source maps upload is off', async () => {
    const plugins = await getResolvedPlugins({
      autoUploadSourceMaps: false,
      _experimental: { vercelCronsMonitoring: true },
    });

    // @ts-expect-error this hook exists and is callable
    const result = await getGlobalValuesPlugin(plugins).load(VIRTUAL_GLOBAL_VALUES_FILE);

    expect(result.code).toBe(
      'globalThis["_sentryVercelCronsConfig"] = "[{\\"path\\":\\"/api/cron/cleanup\\",\\"schedule\\":\\"0 5 * * *\\"}]";\n',
    );
  });

  it('does not inject the cron jobs without `vercelCronsMonitoring`', async () => {
    const plugins = await getResolvedPlugins({ autoUploadSourceMaps: false });

    expect(getGlobalValuesPlugin(plugins)).toBeUndefined();
  });
});

describe('adapter output dir resolution', () => {
  // Resolving the Node adapter's output dir calls `adapter.adapt()`, and `@sveltejs/adapter-node`
  // v6 wipes that dir when it runs - so once, at config time. Deferred to `closeBundle`, it would
  // delete the app SvelteKit just built.
  it('resolves once, before the build, even when `filesToDeleteAfterUpload` is user-specified', async () => {
    const adapt = vi.fn((builder: { writeClient: (dest: string) => void }) => {
      builder.writeClient('custom-build/client');
    });

    const plugins = await sentrySvelteKit({
      autoUploadSourceMaps: true,
      autoInstrument: false,
      sourcemaps: { filesToDeleteAfterUpload: ['./custom-build/**/*.map'] },
    });

    const resolver = plugins.find(plugin => plugin.name === 'sentry-sveltekit-kit-config-resolver')!;
    // @ts-expect-error this hook exists and is callable
    resolver.config({
      plugins: [
        {
          name: 'vite-plugin-sveltekit-setup',
          api: { options: { adapter: { name: '@sveltejs/adapter-node', adapt } } },
        },
      ],
    });

    const sourceMapSettingPlugin = plugins.find(
      plugin => plugin.name === 'sentry-sveltekit-update-source-map-setting-plugin',
    )!;
    const filesToDeletePlugin = plugins.find(
      plugin => plugin.name === 'sentry-sveltekit-files-to-delete-after-upload-setting-plugin',
    )!;
    const globalValuesPlugin = getGlobalValuesPlugin(plugins);

    // This takes the branch that leaves `filesToDeleteAfterUpload` untouched - the adapter still
    // has to be resolved by `configResolved`, not later in `closeBundle`
    // @ts-expect-error these hooks exist and are callable
    await sourceMapSettingPlugin.config({ build: { sourcemap: true } });
    // @ts-expect-error these hooks exist and are callable
    await filesToDeletePlugin.configResolved();

    expect(adapt).toHaveBeenCalledTimes(1);

    // @ts-expect-error these hooks exist and are callable
    await globalValuesPlugin.configResolved({});
    // @ts-expect-error these hooks exist and are callable
    await globalValuesPlugin.load(VIRTUAL_GLOBAL_VALUES_FILE);

    // Shared across the plugins: the adapter must not be invoked once per consumer
    expect(adapt).toHaveBeenCalledTimes(1);
  });
});
