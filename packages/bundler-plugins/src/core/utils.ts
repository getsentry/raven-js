/* oxlint-disable max-lines */
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import childProcess from 'child_process';
import type { SourceMap } from 'magic-string';
import MagicString from 'magic-string';
import {
  _INTERNAL_getReleaseFromCommitEnv as getReleaseFromCommitEnv,
  _INTERNAL_readCommitEnvVar as readCoreCommitEnvVar,
} from '@sentry/core/server';
import { stringifyForCodeInjection } from '@sentry/core';

/**
 * Checks whether the given input is already an array, and if it isn't, wraps it in one.
 *
 * @param maybeArray Input to turn into an array, if necessary
 * @returns The input, if already an array, or an array with the input as the only element, if not
 */
export function arrayify<T = unknown>(maybeArray: T | T[]): T[] {
  return Array.isArray(maybeArray) ? maybeArray : [maybeArray];
}

type PackageJson = Record<string, unknown>;

/**
 * Get the closes package.json from a given starting point upwards.
 * This handles a few edge cases:
 * * Check if a given file package.json appears to be an actual NPM package.json file
 * * Stop at the home dir, to avoid looking too deeply
 */
export function getPackageJson({ cwd, stopAt }: { cwd?: string; stopAt?: string } = {}): PackageJson | undefined {
  return lookupPackageJson(cwd ?? process.cwd(), path.normalize(stopAt ?? os.homedir()));
}

export function parseMajorVersion(ver: string): number | undefined {
  let version = ver;
  // if it has a `v` prefix, remove it
  if (version.startsWith('v')) {
    version = version.slice(1);
  }

  // First, try simple lookup of exact, ~ and ^ versions
  const regex = /^[\^~]?(\d+)(\.\d+)?(\.\d+)?(-.+)?/;

  const match = version.match(regex);
  if (match) {
    return parseInt(match[1] as string, 10);
  }

  // Try to parse e.g. 1.x
  const coerced = parseInt(version, 10);
  if (!Number.isNaN(coerced)) {
    return coerced;
  }

  // Match <= and >= ranges.
  const gteLteRegex = /^[<>]=\s*(\d+)(\.\d+)?(\.\d+)?(-.+)?/;
  const gteLteMatch = version.match(gteLteRegex);
  if (gteLteMatch) {
    return parseInt(gteLteMatch[1] as string, 10);
  }

  // match < ranges
  const ltRegex = /^<\s*(\d+)(\.\d+)?(\.\d+)?(-.+)?/;
  const ltMatch = version.match(ltRegex);
  if (ltMatch) {
    // Two scenarios:
    // a) < 2.0.0 --> return 1
    // b) < 2.1.0 --> return 2

    const major = parseInt(ltMatch[1] as string, 10);

    if (
      // minor version > 0
      (typeof ltMatch[2] === 'string' && parseInt(ltMatch[2].slice(1), 10) > 0) ||
      // patch version > 0
      (typeof ltMatch[3] === 'string' && parseInt(ltMatch[3].slice(1), 10) > 0)
    ) {
      return major;
    }

    return major - 1;
  }

  // match > ranges
  const gtRegex = /^>\s*(\d+)(\.\d+)?(\.\d+)?(-.+)?/;
  const gtMatch = version.match(gtRegex);
  if (gtMatch) {
    // We always return the version here, even though it _may_ be incorrect
    // E.g. if given > 2.0.0, it should be 2 if there exists any 2.x.x version, else 3
    // Since there is no way for us to know this, we're going to assume any kind of patch/feature release probably exists
    return parseInt(gtMatch[1] as string, 10);
  }
  return undefined;
}

// This is an explicit list of packages where we want to include the (major) version number.
const PACKAGES_TO_INCLUDE_VERSION = [
  'react',
  '@angular/core',
  'vue',
  'ember-source',
  'svelte',
  '@sveltejs/kit',
  'webpack',
  'vite',
  'gatsby',
  'next',
  'remix',
  'rollup',
  'esbuild',
];

export function getDependencies(packageJson: PackageJson): {
  deps: string[];
  depsVersions: Record<string, number>;
} {
  const dependencies: Record<string, string> = Object.assign(
    {},
    packageJson['devDependencies'] ?? {},
    packageJson['dependencies'] ?? {},
  );

  const deps = Object.keys(dependencies).sort();

  const depsVersions: Record<string, number> = deps.reduce(
    (depsVersions, depName) => {
      if (PACKAGES_TO_INCLUDE_VERSION.includes(depName)) {
        const version = dependencies[depName] as string;
        const majorVersion = parseMajorVersion(version);
        if (majorVersion) {
          depsVersions[depName] = majorVersion;
        }
      }
      return depsVersions;
    },
    {} as Record<string, number>,
  );

  return { deps, depsVersions };
}

function findPackageJson(cwd: string, stopAt: string): string | undefined {
  let dirName = path.resolve(cwd);

  for (;;) {
    // Stop if we reach this dir
    if (path.normalize(dirName) === stopAt) {
      return undefined;
    }

    const jsonPath = path.join(dirName, 'package.json');
    if (fs.existsSync(jsonPath)) {
      return jsonPath;
    }

    const parentDirName = path.dirname(dirName);
    // We reached the file system root
    if (parentDirName === dirName) {
      return undefined;
    }

    dirName = parentDirName;
  }
}

function lookupPackageJson(cwd: string, stopAt: string): PackageJson | undefined {
  const jsonPath = findPackageJson(cwd, stopAt);

  if (!jsonPath) {
    return undefined;
  }

  try {
    const jsonStr = fs.readFileSync(jsonPath, 'utf8');
    const json = JSON.parse(jsonStr) as PackageJson;

    // Ensure it is an actual package.json
    // This is very much not bulletproof, but should be good enough
    if ('name' in json || 'private' in json) {
      return json;
    }
  } catch {
    // Ignore and walk up
  }

  // Continue up the tree, if we find a fitting package.json
  const newCwd = path.dirname(path.resolve(`${jsonPath}/..`));
  return lookupPackageJson(newCwd, stopAt);
}

/**
 * Deterministically hashes a string and turns the hash into a uuid.
 */
export function stringToUUID(str: string): string {
  const sha256Hash = crypto.createHash('sha256').update(str).digest('hex');

  // Position 16 is fixed to either 8, 9, a, or b in the uuid v4 spec (10xx in binary)
  // RFC 4122 section 4.4
  const v4variant = ['8', '9', 'a', 'b'][sha256Hash.substring(16, 17).charCodeAt(0) % 4] as string;

  return `${sha256Hash.substring(0, 8)}-${sha256Hash.substring(8, 12)}-4${sha256Hash.substring(13, 16)}-${v4variant}${sha256Hash.substring(17, 20)}-${sha256Hash.substring(20, 32)}`.toLowerCase();
}

export function gitRevision(): string | undefined {
  let gitRevision: string | undefined;
  try {
    gitRevision = childProcess
      .execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      .toString()
      .trim();
  } catch {
    // noop
  }
  return gitRevision;
}

// Mirrors the CLI's `set-commits` fallback for builds without an `origin` remote. Vercel is left out
// because the CLI only reads `VERCEL_GIT_*` on production builds.
const CI_REPOSITORY_ENV_VARS = [
  'GITHUB_REPOSITORY',
  'CI_PROJECT_PATH',
  'BITBUCKET_REPO_FULL_NAME',
  'RENDER_GIT_REPO_SLUG',
  'RAILWAY_GIT_REPO_NAME',
  'CIRCLE_PROJECT_REPONAME',
  'BUILDKITE_REPO',
  'BUILD_REPOSITORY_URI',
] as const;

/**
 * Whether commit association can find the repository: from the given git remote, or from CI variables.
 */
export function canAutoDetectRepository(remote = 'origin'): boolean {
  if (
    CI_REPOSITORY_ENV_VARS.some(name => process.env[name]) ||
    (process.env['NETLIFY'] && process.env['REPOSITORY_URL'])
  ) {
    return true;
  }
  try {
    childProcess.execFileSync('git', ['remote', 'get-url', remote], { stdio: 'ignore', windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the `owner/repo` path of a git remote, e.g. `getsentry/sentry-javascript` for
 * `git@github.com:getsentry/sentry-javascript.git`.
 */
export function getGitRemoteRepository(remote: string): string | undefined {
  let url: string;
  try {
    url = childProcess
      .execFileSync('git', ['remote', 'get-url', remote], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      .toString()
      .trim();
  } catch {
    return undefined;
  }

  let repoPath: string;
  try {
    repoPath = new URL(url).pathname;
  } catch {
    // scp-like syntax, `git@host:owner/repo.git`
    repoPath = url.slice(url.indexOf(':') + 1);
  }
  const repository = repoPath.replace(/^\/+|\/+$/g, '').replace(/\.git$/, '');
  return repository.includes('/') ? repository : undefined;
}

/**
 * Tries to guess a release name based on environmental data.
 */
export function determineReleaseName(): string | undefined {
  return getReleaseFromCommitEnv(warnAboutPlaceholderCommitEnvVar) || gitRevision();
}

/**
 * Resolves the release name the way the bundler plugins do: the configured name, then the `SENTRY_RELEASE`
 * environment variable, then a name detected from CI environment variables or git.
 *
 * Framework SDKs that pass the release to the SDK at runtime use this to get the same name the plugin uses.
 */
export function resolveReleaseName(name?: string): string | undefined {
  return name ?? process.env['SENTRY_RELEASE'] ?? determineReleaseName();
}

// Release detection and commit association can read the same variable in one build.
const warnedPlaceholderEnvVars = new Set<string>();

function warnAboutPlaceholderCommitEnvVar(name: string): void {
  if (warnedPlaceholderEnvVars.has(name)) {
    return;
  }
  warnedPlaceholderEnvVars.add(name);
  // This runs before the plugin logger exists, so `silent: true` does not suppress it. That is
  // deliberate: a warning that is easy to miss is how this misconfiguration went unnoticed.
  // oxlint-disable-next-line sdk/no-unsandboxed-console -- build-time plugin output
  console.warn(
    `[@sentry/bundler-plugins] Ignoring the ${name} environment variable as a release name, because its value is its own name. Set the release explicitly, or fix the variable in your build environment.`,
  );
}

/**
 * Reads an environment variable that should hold a commit SHA, ignoring a value that is the
 * variable's own name. See `_INTERNAL_readCommitEnvVar` in `@sentry/core/server`.
 */
export function readCommitEnvVar(name: string): string | undefined {
  return readCoreCommitEnvVar(name, warnAboutPlaceholderCommitEnvVar);
}

/**
 * Generates code for the global injector which is responsible for setting the global
 * `SENTRY_RELEASE` & `SENTRY_BUILD_INFO` variables.
 */
export function generateReleaseInjectorCode({
  release,
  injectBuildInformation,
}: {
  release: string;
  injectBuildInformation: boolean;
}): CodeInjection {
  let code = `e.SENTRY_RELEASE={id:${stringifyForCodeInjection(release)}};`;

  if (injectBuildInformation) {
    const buildInfo = getBuildInformation();

    code += `e.SENTRY_BUILD_INFO=${stringifyForCodeInjection(buildInfo)};`;
  }

  return new CodeInjection(code);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function generateModuleMetadataInjectorCode(metadata: any): CodeInjection {
  // We are merging the metadata objects in case modules are bundled twice with the plugin
  // Use try-catch to avoid issues when bundlers rename global variables like 'window' to 'k'
  return new CodeInjection(
    `e._sentryModuleMetadata=e._sentryModuleMetadata||{},e._sentryModuleMetadata[(new e.Error).stack]=function(e){for(var n=1;n<arguments.length;n++){var a=arguments[n];if(null!=a)for(var t in a)a.hasOwnProperty(t)&&(e[t]=a[t])}return e}({},e._sentryModuleMetadata[(new e.Error).stack],${stringifyForCodeInjection(
      metadata,
    )});`,
  );
}

export function getBuildInformation(): {
  deps: string[];
  depsVersions: Record<string, number>;
  nodeVersion: number | undefined;
} {
  const packageJson = getPackageJson();

  const { deps, depsVersions } = packageJson ? getDependencies(packageJson) : { deps: [], depsVersions: {} };

  return {
    deps,
    depsVersions,
    nodeVersion: parseMajorVersion(process.version),
  };
}

export function stripQueryAndHashFromPath(path: string): string {
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return path.split('?')[0]!.split('#')[0]!;
}

/** The placeholder that the Node SDK's `modulesIntegration` reads the module versions from. */
export const SERVER_MODULES_PLACEHOLDER = '__SENTRY_SERVER_MODULES__';

/** The `define` entry that replaces the module versions placeholder, for bundlers with `define` support. */
export function getServerModulesDefinition(serverModules: Record<string, string>): Record<string, string> {
  return { [SERVER_MODULES_PLACEHOLDER]: stringifyForCodeInjection(serverModules) };
}

/** The replacement for the module versions placeholder in plain code, where the object needs parentheses. */
export function getServerModulesReplacement(serverModules: Record<string, string>): Record<string, string> {
  return { [SERVER_MODULES_PLACEHOLDER]: `(${stringifyForCodeInjection(serverModules)})` };
}

/** The boolean flags as code, such as `'false'`. Flags without a value are left out. */
function getBooleanFlagReplacements(replacementValues: Record<string, boolean | undefined>): Record<string, string> {
  const replacements: Record<string, string> = {};
  Object.keys(replacementValues).forEach(key => {
    const value = replacementValues[key];
    if (typeof value === 'boolean') {
      replacements[key] = JSON.stringify(value);
    }
  });
  return replacements;
}

/** Replaces every occurrence of each key of `replacements` in `code` with its value. */
export function replaceInCode(
  code: string,
  replacements: Record<string, string>,
): { code: string; map: SourceMap } | null {
  const ms = new MagicString(code);

  Object.keys(replacements).forEach(key => {
    ms.replaceAll(key, replacements[key] as string);
  });

  if (ms.hasChanged()) {
    return {
      code: ms.toString(),
      map: ms.generateMap({ hires: 'boundary' }),
    };
  }

  return null;
}

export function replaceBooleanFlagsInCode(
  code: string,
  replacementValues: Record<string, boolean | undefined>,
): { code: string; map: SourceMap } | null {
  return replaceInCode(code, getBooleanFlagReplacements(replacementValues));
}

// https://turbo.build/repo/docs/reference/system-environment-variables#environment-variables-in-tasks
export function getTurborepoEnvPassthroughWarning(envVarName: string): string {
  return process.env['TURBO_HASH']
    ? `\nYou seem to be using Turborepo, did you forget to put ${envVarName} in \`passThroughEnv\`? https://turbo.build/repo/docs/reference/configuration#passthroughenv`
    : '';
}

/**
 * Gets the projects from the project option. This might be a single project or an array of projects.
 */
export function getProjects(project: string | string[] | undefined): string[] | undefined {
  if (Array.isArray(project)) {
    return project;
  }

  if (project) {
    return [project];
  }

  return undefined;
}

/**
 * Checks if a chunk contains only import/export statements and no substantial code.
 *
 * In Vite MPA (multi-page application) mode, HTML entry points create "facade" chunks
 * that only contain import statements to load shared modules. These should not have
 * Sentry code injected. However, in SPA mode, the main bundle also has an HTML facade
 * but contains substantial application code that SHOULD have debug IDs injected.
 *
 * @ref https://github.com/getsentry/sentry-javascript-bundler-plugins/issues/829
 * @ref https://github.com/getsentry/sentry-javascript-bundler-plugins/issues/839
 */
export function containsOnlyImports(code: string): boolean {
  const codeWithoutImports = code
    // Remove side effect imports: import '/path'; or import "./path";
    // Using explicit negated character classes to avoid polynomial backtracking
    .replace(/^\s*import\s+(?:'[^'\n]*'|"[^"\n]*"|`[^`\n]*`)[\s;]*$/gm, '')
    // Remove named/default imports: import x from '/path'; import { x } from '/path';
    .replace(/^\s*import\b[^'"`\n]*\bfrom\s+(?:'[^'\n]*'|"[^"\n]*"|`[^`\n]*`)[\s;]*$/gm, '')
    // Remove re-exports: export * from '/path'; export { x } from '/path';
    .replace(/^\s*export\b[^'"`\n]*\bfrom\s+(?:'[^'\n]*'|"[^"\n]*"|`[^`\n]*`)[\s;]*$/gm, '')
    // Remove block comments
    .replace(/\/\*[\s\S]*?\*\//g, '')
    // Remove line comments
    .replace(/\/\/.*$/gm, '')
    // Remove "use strict" directives
    .replace(/["']use strict["']\s*;?/g, '')
    .trim();

  return codeWithoutImports.length === 0;
}

export class CodeInjection {
  // The code below is mostly ternary operators because it saves bundle size.
  // The checks are to support as many environments as possible. (Node.js, Browser, webworkers, etc.)
  private readonly header: string;
  private readonly footer: string;

  constructor(private body: string = '') {
    // `globalThis` is checked first so the other identifiers are never evaluated
    // where it exists. A downstream bundler that runs over an already-injected
    // chunk can turn a free `global` into a `const` it declares further down the
    // file (Nitro's node compat does this). Reading that binding from the top of
    // the file hits the temporal dead zone, and `typeof` throws there instead of
    // returning "undefined", so the whole injection was silently swallowed by the
    // `catch` below and the chunk registered no debug ID.
    this.header = `!function(){try{var e="undefined"!=typeof globalThis?globalThis:"undefined"!=typeof window?window:"undefined"!=typeof global?global:"undefined"!=typeof self?self:{};`;
    this.footer = '}catch(e){}}();';
  }

  public code(): string {
    if (this.isEmpty()) {
      return '';
    }

    return this.header + this.body + this.footer;
  }

  public isEmpty(): boolean {
    return this.body.length === 0;
  }

  public append(code: CodeInjection | string): void {
    if (code instanceof CodeInjection) {
      this.body += code.body;
    } else {
      this.body += code;
    }
  }

  public clear(): void {
    this.body = '';
  }

  public clone(): CodeInjection {
    return new CodeInjection(this.body);
  }
}
