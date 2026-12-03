import type { ModuleMetadata, ModuleMetadataCallback, ResolveSourceMapHook } from '@sentry/core';

export type {
  ModuleMetadata,
  ModuleMetadataCallback,
  ModuleMetadataCallbackArgs,
  ResolveSourceMapHook,
} from '@sentry/core';

export interface Options {
  /**
   * The slug of the Sentry organization associated with the app.
   *
   * This value can also be specified via the `SENTRY_ORG` environment variable.
   */
  org?: string;

  /**
   * The slug of the Sentry project associated with the app.
   *
   * When uploading source maps, you can specify multiple projects (as an array) to upload
   * the same source maps to multiple projects. This is useful in monorepo environments
   * where multiple projects share the same release.
   *
   * This value can also be specified via the `SENTRY_PROJECT` environment variable.
   */
  project?: string | string[];

  /**
   * The authentication token to use for all communication with Sentry.
   * Can be obtained from https://sentry.io/orgredirect/organizations/:orgslug/settings/auth-tokens/.
   *
   * This value can also be specified via the `SENTRY_AUTH_TOKEN` environment variable.
   *
   * @see https://docs.sentry.io/product/accounts/auth-tokens/#organization-auth-tokens
   */
  authToken?: string | undefined;

  /**
   * The base URL of your Sentry instance. Use this if you are using a self-hosted
   * or Sentry instance other than sentry.io.
   *
   * This value can also be set via the `SENTRY_URL` environment variable.
   *
   * @default The server that a `sntrys_` organization auth token was created on, otherwise "https://sentry.io"
   */
  url?: string;

  /**
   * Additional headers to send with every outgoing request to Sentry.
   */
  headers?: Record<string, string>;

  /**
   * Enable debug information logs during build-time.
   * Enabling this will give you, for example, logs about source maps.
   *
   * This option also propagates the debug flag to the Sentry CLI by setting
   * the `SENTRY_LOG_LEVEL` environment variable to `"debug"` if it's not already set.
   * If you have explicitly set `SENTRY_LOG_LEVEL`, this option will be ignored.
   *
   * @default false
   */
  debug?: boolean;

  /**
   * Suppresses all build logs (all log levels, including errors).
   *
   * @default false
   */
  silent?: boolean;

  /**
   * When an error occurs during release creation or sourcemaps upload, the plugin will call this function.
   *
   * By default, the plugin will simply throw an error, thereby stopping the bundling process.
   * If an `errorHandler` callback is provided, compilation will continue, unless an error is
   * thrown in the provided callback.
   *
   * To allow compilation to continue but still emit a warning, set this option to the following:
   *
   * ```js
   * (err) => {
   *   console.warn(err);
   * }
   * ```
   */
  errorHandler?: (err: Error) => void;

  /**
   * If this flag is `true`, internal plugin errors and performance data will be sent to Sentry.
   * It will not collect any sensitive or user-specific data.
   *
   * At Sentry, we like to use Sentry ourselves to deliver faster and more stable products.
   * We're very careful of what we're sending. We won't collect anything other than error
   * and high-level performance data. We will never collect your code or any details of the
   * projects in which you're using this plugin.
   *
   * @default true
   */
  telemetry?: boolean;

  /**
   * Completely disables all functionality of the plugin.
   *
   * Defaults to `false`.
   */
  disable?: boolean;

  /**
   * Options related to source maps upload and processing.
   */
  sourcemaps?: {
    /**
     * Whether the plugin uploads source maps to Sentry.
     *
     * With `false` the plugin uploads nothing, but it still injects debug IDs: the bundles get the debug ID snippet and
     * a `//# debugId=` comment, and the emitted source maps get the matching `debug_id` field. Use this to upload the
     * source maps yourself later, for example with `sentry sourcemap upload`. No `inject` step is needed.
     *
     * With `false` the plugin only turns source maps on when `sourcemaps.delete` is `false`.
     *
     * @default true
     */
    upload?: boolean;

    /**
     * Whether the plugin injects debug IDs into the bundles and their source maps.
     *
     * With `false` the plugin adds no debug IDs and uploads no source maps, because the upload matches files by debug
     * ID. Use this when another tool injects the debug IDs and uploads the source maps, for example the Sentry CLI.
     *
     * @default true
     */
    injectDebugIds?: boolean;

    /**
     * Whether source maps are removed from the build output.
     *
     * - Unset: the plugin removes the source maps it turned on itself, that is, when the bundler's source map setting
     *   was not set. Source maps you turned on stay.
     * - `true`: the plugin removes every source map of the build, also the ones you turned on, and also those of
     *   chunks that `sourcemaps.assets` or `sourcemaps.ignore` keep out of the upload. Visible source maps are
     *   switched to hidden ones, so that no `sourceMappingURL` comment points to a removed file.
     * - `false`: the plugin removes no source map. When the bundler's source map setting is not set, the plugin turns
     *   hidden source maps on and they stay in the build output.
     *
     * `true` and `false` do not depend on an upload. They also apply when the upload is switched off, when it cannot
     * run (for example without an auth token) and when it fails.
     *
     * With Rollup, Vite and webpack the removed source maps are never written to the output directory. With esbuild
     * they are deleted after the build.
     */
    delete?: boolean;

    // TODO(v12): Remove `disable`. `upload` and `injectDebugIds` replace it.
    /**
     * Disables all functionality related to sourcemaps if set to `true`.
     *
     * If set to `"disable-upload"`, the plugin will not upload sourcemaps to Sentry, but will still inject debug IDs
     * into the build artifacts: the bundles receive the runtime debug ID snippet and a `//# debugId=` comment, and the
     * emitted source maps receive the matching `debug_id` field. This happens inside the bundler's build pipeline, so
     * hashes computed by later build steps (e.g. for subresource integrity) include the debug IDs.
     *
     * This is useful if you want to manually upload sourcemaps to Sentry at a later point in time, e.g. with
     * `sentry sourcemap upload`. The artifacts already carry their debug IDs, so no `inject` step is needed.
     *
     * @default false
     */
    disable?: boolean | 'disable-upload';

    /**
     * A glob or an array of globs that specify the build artifacts and source maps that will be uploaded to Sentry.
     *
     * The globbing patterns must follow the implementation of the `glob` package: https://www.npmjs.com/package/glob#glob-primer
     *
     * If this option is not specified, the plugin will try to upload all JavaScript files and source map files that are created during build.
     *
     * Use the `debug` option to print information about which files end up being uploaded.
     *
     */
    assets?: string | string[];

    /**
     * A glob or an array of globs that specifies which build artifacts should not be uploaded to Sentry.
     *
     * The globbing patterns must follow the implementation of the `glob` package: https://www.npmjs.com/package/glob#glob-primer
     *
     * Use the `debug` option to print information about which files end up being uploaded.
     *
     * @default []
     */
    ignore?: string | string[];

    /**
     * Hook to rewrite the `sources` field inside the source map before being uploaded to Sentry. Does not modify the actual source map.
     *
     * The hook receives the source path, the parsed source map object, and a context object containing `mapDir` -
     * the directory of the source map file, useful for resolving relative source paths.
     *
     * Defaults to making all sources relative to `process.cwd()` while building.
     */
    rewriteSources?: RewriteSourcesHook;

    /**
     * Hook to customize source map file resolution.
     *
     * The hook is called with the absolute path of the build artifact and the value of the `//# sourceMappingURL=`
     * comment, if present. The hook should then return an absolute path (or a promise that resolves to one) indicating
     * where to find the artifact's corresponding source map file. If no path is returned or the returned path doesn't
     * exist, the standard source map resolution process will be used.
     *
     * The standard process first tries to resolve based on the `//# sourceMappingURL=` value (it supports `file://`
     * urls and absolute/relative paths). If that path doesn't exist, it then looks for a file named
     * `${artifactName}.map` in the same directory as the artifact.
     *
     * Note: This is mostly helpful for complex builds with custom source map generation. For example, if you put source
     * maps into a separate directory and rewrite the `//# sourceMappingURL=` comment to something other than a relative
     * directory, sentry will be unable to locate the source maps for a given build artifact. This hook allows you to
     * implement the resolution process yourself.
     *
     * Use the `debug` option to print information about source map resolution.
     */
    resolveSourceMap?: ResolveSourceMapHook;

    /**
     * A glob or an array of globs that specifies the build artifacts that should be deleted after the artifact upload to Sentry has been completed.
     *
     * Note: If you pass in a Promise that resolves to a string or array, the plugin will await the Promise and use
     * the resolved value globs. This is useful if you need to dynamically determine the files to delete. Some
     * higher-level Sentry SDKs or options use this feature (e.g., SvelteKit).
     *
     * The globbing patterns must follow the implementation of the `glob` package: https://www.npmjs.com/package/glob#glob-primer
     *
     * Use the `debug` option to print information about which files end up being deleted.
     */
    filesToDeleteAfterUpload?: string | string[] | Promise<string | string[] | undefined>;

    /**
     * Whether source maps are removed from the build output after they are uploaded to Sentry.
     *
     * When unset, the plugin removes only the source maps it turned on itself, that is, when the bundler's source map
     * setting was not set. `true` also removes source maps you enabled yourself. `false` never removes them; the plugin
     * still turns on hidden source maps when the setting is not set, so they can be uploaded.
     *
     * When the plugin turned source maps on, none of them reach the build output, not even those of chunks that
     * `sourcemaps.assets` or `sourcemaps.ignore` keep out of the upload. Source maps you enabled yourself are only
     * removed for the JavaScript chunks that were uploaded; excluded chunks keep theirs.
     *
     * `true` removes source maps you enabled yourself even when no upload runs, for example without an auth token.
     * With `sourcemaps.disable` set, the plugin keeps them for a manual upload and warns. The plugin does not turn
     * source maps on when it cannot upload them.
     *
     * With webpack's array form of `devtool`, `true` replaces the array with one hidden source map setting for
     * all asset types, because webpack hides the array from plugins.
     *
     * With Rollup, Vite and webpack the removed source maps are never written to the output directory. With esbuild
     * they are deleted after the upload.
     */
    deleteSourcemapsAfterUpload?: boolean;
  };

  /**
   * Options related to managing the Sentry releases for a build.
   *
   * More info: https://docs.sentry.io/product/releases/
   */
  release?: {
    /**
     * Unique identifier for the release you want to create.
     *
     * This value can also be specified via the `SENTRY_RELEASE` environment variable.
     *
     * Defaults to automatically detecting a value for your environment.
     * This includes values for Cordova, Heroku, AWS CodeBuild, CircleCI, Xcode, and Gradle, and otherwise uses the git `HEAD`'s commit SHA
     * (the latter requires access to git CLI and for the root directory to be a valid repository).
     *
     * If no `name` is provided and the plugin can't automatically detect one, no release will be created.
     */
    name?: string;

    /**
     * Whether the plugin should inject release information into the build for the SDK to pick it up when sending events. (recommended)
     *
     * The plugin injects the release into the chunks that load at startup. The release name usually changes on every
     * commit, so these chunks get new content hashes, and new file names, on every release, even when their code did not
     * change. The chunks that import them get new file names too, so returning visitors download all of them again.
     *
     * To keep these file names stable, set this to `'html'`. The plugin then adds the release to the `<head>` of each
     * emitted HTML page, in an inline `<script>`, and not to any chunk. The Vite plugin supports this for builds with
     * HTML entry points, and the webpack plugin for builds that generate their HTML with `html-webpack-plugin`. A
     * Content Security Policy must allow the inline script, for example with Vite's `html.cspNonce` or a hash of the
     * script. Where the plugin cannot add the release to HTML, it warns and injects it into the startup chunks.
     *
     * You can also set this to `false` and pass `release` to `Sentry.init` at runtime, from a value that is not part of
     * your bundled code. A release written into bundled code, for example with `define`, changes the content hashes in
     * the same way.
     *
     * Defaults to `true`.
     */
    inject?: boolean | 'html';

    /**
     * Whether the plugin should create a release on Sentry during the build.
     *
     * Note that a release may still appear in Sentry even if this value is `false`. Any Sentry event that has a release value attached
     * will automatically create a release (for example, via the `inject` option).
     *
     * @default true
     */
    create?: boolean;

    /**
     * Whether to automatically finalize the release. The release is finalized by adding an end timestamp after the build ends.
     *
     * @default true
     */
    finalize?: boolean;

    /**
     * Unique distribution identifier for the release. Used to further segment the release.
     *
     * Usually your build number.
     */
    dist?: string;

    /**
     * Version control system (VCS) remote name.
     *
     * This value can also be specified via the `SENTRY_VSC_REMOTE` environment variable.
     *
     * @default "origin"
     */
    vcsRemote?: string;

    /**
     * Configuration for associating the release with its commits in Sentry.
     *
     * Set to `false` to disable commit association.
     *
     * @default { auto: true }
     */
    setCommits?: SetCommitsOptions | false;

    /**
     * Configuration for adding deployment information to the release in Sentry.
     *
     * Set to `false` to disable automatic deployment detection and creation.
     */
    deploy?: DeployOptions | false;

    /**
     * Legacy method of uploading source maps. (not recommended unless necessary)
     *
     * One or more paths that should be scanned recursively for sources.
     *
     * Each path can be given as a string or an object with more specific options.
     *
     * The modern version of doing source maps upload is more robust and way easier to get working but has to inject a very small snippet of JavaScript into your output bundles.
     * In situations where this leads to problems (e.g subresource integrity) you can use this option as a fallback.
     */
    uploadLegacySourcemaps?: string | IncludeEntry | Array<string | IncludeEntry>;
  };

  /**
   * Options for bundle size optimizations by excluding certain features.
   */
  bundleSizeOptimizations?: {
    /**
     * Exclude debug statements from the bundle, thus disabling features like the SDK's `debug` option.
     *
     * If set to `true`, the plugin will attempt to tree-shake (remove) any debugging code within the Sentry SDK during the build.
     * Note that the success of this depends on tree-shaking being enabled in your build tooling.
     *
     * @default false
     */
    excludeDebugStatements?: boolean;

    /**
     * Exclude tracing functionality from the bundle, thus disabling features like performance monitoring.
     *
     * If set to `true`, the plugin will attempt to tree-shake (remove) code within the Sentry SDK that is related to tracing and performance monitoring.
     * Note that the success of this depends on tree-shaking being enabled in your build tooling.
     *
     * **Notice:** Do not enable this when you're using any performance monitoring-related SDK features (e.g. `Sentry.startTransaction()`).

     * @default false
     */
    excludeTracing?: boolean;

    /**
     * Exclude the Node SDK's runtime diagnostics-channel injection from the bundle.
     *
     * If set to `true`, the plugin will attempt to tree-shake (remove) code that installs the Node SDK's
     * runtime module hooks (e.g. for Express instrumentation) at load time. Note that the success of this
     * depends on tree-shaking being enabled in your build tooling.
     *
     * Only enable this when the diagnostics channels are injected at build time (via the bundler plugin) or
     * when you otherwise do not rely on the runtime channel injection. This is equivalent to setting
     * `enableRuntimeChannelInjection: false` in the SDK's `init` options.
     *
     * @default false
     */
    excludeChannelInjection?: boolean;

    /**
     * If set to `true`, the plugin will attempt to tree-shake (remove) code related to the Sentry SDK's Session Replay Canvas recording functionality.
     * Note that the success of this depends on tree-shaking being enabled in your build tooling.
     *
     * You can safely do this when you do not want to capture any Canvas activity via Sentry Session Replay.
     *
     * @deprecated In versions v7.78.0 and later of the Sentry JavaScript SDKs, canvas recording is opt-in making this option redundant.
     */
    excludeReplayCanvas?: boolean;

    /**
     * Exclude Replay Shadow DOM functionality from the bundle.
     *
     * If set to `true`, the plugin will attempt to tree-shake (remove) code related to the Sentry SDK's Session Replay Shadow DOM recording functionality.
     * Note that the success of this depends on tree-shaking being enabled in your build tooling.
     *
     * This option is safe to be used when you do not want to capture any Shadow DOM activity via Sentry Session Replay.
     *
     * @default false
     */
    excludeReplayShadowDom?: boolean;

    /**
     * Exclude Replay iFrame functionality from the bundle.
     *
     * If set to `true`, the Sentry SDK will attempt to tree-shake (remove) code related to the Sentry SDK's Session Replay `iframe` recording functionality.
     * Note that the success of this depends on tree-shaking being enabled in your build tooling.
     *
     * You can safely do this when you do not want to capture any `iframe` activity via Sentry Session Replay.
     *
     * @default false
     */
    excludeReplayIframe?: boolean;

    /**
     * Exclude Replay worker functionality from the bundle.
     *
     * If set to `true`, the Sentry SDK will attempt to tree-shake (remove) code related to the Sentry SDK's Session Replay's Compression Web Worker.
     * Note that the success of this depends on tree-shaking being enabled in your build tooling.
     *
     * **Notice:** You should only use this option if you manually host a compression worker and configure it in your Sentry Session Replay integration config via the `workerUrl` option.
     *
     * @default false
     */
    excludeReplayWorker?: boolean;
  };

  /**
   * Options related to react component name annotations.
   * Disabled by default, unless a value is set for this option.
   * When enabled, your app's DOM will automatically be annotated during build-time with their respective component names.
   * This will unlock the capability to search for Replays in Sentry by component name, as well as see component names in breadcrumbs and performance monitoring.
   * Please note that this feature is not currently supported by the esbuild bundler plugins, and will only annotate React components
   */
  reactComponentAnnotation?: {
    /**
     * Whether the component name annotate plugin should be enabled or not.
     */
    enabled?: boolean;
    /**
     * A list of strings representing the names of components to ignore. The plugin will not apply `data-sentry` annotations on the DOM element for these components.
     */
    ignoredComponents?: string[];
    /**
     * An experimental component annotation injection mode that injects
     * annotations into HTML rather than React components.
     */
    _experimentalInjectIntoHtml?: boolean;
  };

  /**
   * Metadata that should be associated with the built application.
   *
   * The metadata is serialized and can be looked up at runtime from within the SDK (for example in the `beforeSend`,
   * event processors, or the transport), allowing for custom event filtering logic or routing of events.
   *
   * Metadata can either be passed directly or alternatively a callback can be provided that will be
   * called with the following parameters:
   * - `org`: The organization slug.
   * - `project`: The project slug (when multiple projects are configured, this is the first project).
   * - `projects`: An array of all project slugs (available when multiple projects are configured).
   * - `release`: The release name.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  moduleMetadata?: ModuleMetadata | ModuleMetadataCallback;

  /**
   * A key which will embedded in all the bundled files. The SDK will be able to use the key to apply filtering
   * rules, for example using the `thirdPartyErrorFilterIntegration`.
   */
  applicationKey?: string;

  /**
   * Injects the installed versions of the app's dependencies for the Node SDK's `modulesIntegration`, which
   * otherwise reads them from `node_modules` at runtime. Only takes effect when the SDK is bundled.
   *
   * Defaults to server builds only (Vite SSR, webpack `node` targets, esbuild `platform: 'node'`, Bun); plain Rollup
   * needs `true`, and `false` disables it. Avoid `true` for browser builds, as it ships the list to users.
   */
  injectModuleVersions?: boolean;

  /**
   * Options that are considered experimental and subject to change.
   *
   * @experimental API that does not follow semantic versioning and may change in any release
   */
  _experiments?: {
    /**
     * If set to true, the plugin will inject an additional `SENTRY_BUILD_INFO` variable.
     * This contains information about the build, e.g. dependencies, node version and other useful data.
     *
     * Defaults to `false`.
     */
    injectBuildInformation?: boolean;
  } & Record<string, unknown>;

  /**
   * Options that are useful for building wrappers around the plugin. You likely don't need these options unless you
   * are distributing a tool that depends on this plugin
   */
  _metaOptions?: {
    /**
     * Overrides the prefix that come before logger messages. (e.g. `[some-prefix] Info: Some log message`)
     *
     * Example value: `[sentry-webpack-plugin (client)]`
     */
    loggerPrefixOverride?: string;

    /**
     * The directory of the app's `package.json`, which `injectModuleVersions` reads the dependencies from. Defaults to
     * the bundler's root, or the current working directory where the bundler has none, such as Rollup.
     */
    projectRoot?: string;

    /**
     * Arbitrary telemetry items.
     */
    telemetry?: {
      /**
       * The meta framework using the plugin.
       */
      metaFramework?: string;
      /**
       * The major version of the bundler (e.g., "4" or "5" for webpack).
       */
      bundlerMajorVersion?: string;
    };
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type RewriteSourcesHook = (source: string, map: any, context?: { mapDir: string }) => string;

export type IncludeEntry = {
  /**
   * One or more paths to scan for files to upload.
   */
  paths: string[];

  /**
   * One or more paths to ignore during upload.
   * Overrides entries in ignoreFile file.
   *
   * Defaults to `['node_modules']` if neither `ignoreFile` nor `ignore` is set.
   */
  ignore?: string | string[];

  /**
   * Path to a file containing list of files/directories to ignore.
   *
   * Can point to `.gitignore` or anything with the same format.
   */
  ignoreFile?: string;

  /**
   * Array of file extensions of files to be collected for the file upload.
   *
   * By default the following file extensions are processed: js, map, jsbundle and bundle.
   */
  ext?: string[];

  /**
   * URL prefix to add to the beginning of all filenames.
   * Defaults to '~/' but you might want to set this to the full URL.
   *
   * This is also useful if your files are stored in a sub folder. eg: url-prefix '~/static/js'.
   */
  urlPrefix?: string;

  /**
   * URL suffix to add to the end of all filenames.
   * Useful for appending query parameters.
   */
  urlSuffix?: string;

  /**
   * When paired with the `rewrite` option, this will remove a prefix from filename references inside of
   * sourcemaps. For instance you can use this to remove a path that is build machine specific.
   * Note that this will NOT change the names of uploaded files.
   */
  stripPrefix?: string[];

  /**
   * When paired with the `rewrite` option, this will add `~` to the `stripPrefix` array.
   *
   * Defaults to `false`.
   */
  stripCommonPrefix?: boolean;

  /**
   * Determines whether sentry-cli should attempt to link minified files with their corresponding maps.
   * By default, it will match files and maps based on name, and add a Sourcemap header to each minified file
   * for which it finds a map. Can be disabled if all minified files contain sourceMappingURL.
   *
   * Defaults to true.
   */
  sourceMapReference?: boolean;

  /**
   * Enables rewriting of matching source maps so that indexed maps are flattened and missing sources
   * are inlined if possible.
   *
   * Defaults to true
   */
  rewrite?: boolean;

  /**
   * When `true`, attempts source map validation before upload if rewriting is not enabled.
   * It will spot a variety of issues with source maps and cancel the upload if any are found.
   *
   * Defaults to `false` as this can cause false positives.
   */
  validate?: boolean;
};

export interface SentrySDKBuildFlags extends Record<string, boolean | undefined> {
  __SENTRY_DEBUG__?: boolean;
  __SENTRY_TRACING__?: boolean;
  __SENTRY_CHANNEL_INJECTION__?: boolean;
  __RRWEB_EXCLUDE_CANVAS__?: boolean;
  __RRWEB_EXCLUDE_IFRAME__?: boolean;
  __RRWEB_EXCLUDE_SHADOW_DOM__?: boolean;
  __SENTRY_EXCLUDE_REPLAY_WORKER__?: boolean;
}

export type SetCommitsOptions = (AutoSetCommitsOptions | ManualSetCommitsOptions) & {
  /**
   * The commit before the beginning of this release (in other words,
   * the last commit of the previous release).
   *
   * Defaults to the last commit of the previous release in Sentry.
   *
   * If there was no previous release, the last 10 commits will be used.
   */
  previousCommit?: string;

  /**
   * If the flag is to `true` and the previous release commit was not found
   * in the repository, the plugin creates a release with the default commits
   * count instead of failing the command.
   *
   * Defaults to `false`.
   */
  ignoreMissing?: boolean;

  /**
   * If this flag is set, the setCommits step will not fail and just exit
   * silently if no new commits for a given release have been found.
   *
   * Defaults to `false`.
   */
  ignoreEmpty?: boolean;
};

type AutoSetCommitsOptions = {
  /**
   * Automatically sets `commit` and `previousCommit`. Sets `commit` to `HEAD`
   * and `previousCommit` as described in the option's documentation.
   *
   * The commits are linked through the repository integration in Sentry. When no
   * integration matches the repository, the commits are read from the local git history.
   *
   * If you set this to `true`, manually specified `commit` and `previousCommit`
   * options will be overridden. It is best to not specify them at all if you
   * set this option to `true`.
   */
  auto: true;

  repo?: undefined;
  commit?: undefined;
};

type ManualSetCommitsOptions = {
  auto?: false | undefined;

  /**
   * The full repo name as defined in Sentry.
   *
   * Required if the `auto` option is not set to `true`.
   */
  repo: string;

  /**
   * The current (last) commit in the release.
   *
   * Required if the `auto` option is not set to `true`.
   */
  commit: string;
};

type DeployOptions = {
  /**
   * Environment for this release. Values that make sense here would
   * be `production` or `staging`.
   */
  env: string;

  /**
   * Deployment start time in Unix timestamp (in seconds) or ISO 8601 format.
   */
  started?: number | string;

  /**
   * Deployment finish time in Unix timestamp (in seconds) or ISO 8601 format.
   */
  finished?: number | string;

  /**
   * Deployment duration (in seconds). Can be used instead of started and finished.
   */
  time?: number;

  /**
   * Human-readable name for the deployment.
   */
  name?: string;

  /**
   * URL that points to the deployment.
   */
  url?: string;
};

export type HandleRecoverableErrorFn = (error: unknown, throwByDefault: boolean) => void;

/**
 * @internal For Sentry SDK packages only. It can change in any release.
 *
 * Like `Options`, but with the SDK's own source map deletion decision in
 * `sourcemaps.sdkDeleteSourceMaps` and the SDK's own files to delete in
 * `sourcemaps.sdkFilesToDeleteAfterUpload`. The plugin calls the function form of `sdkDeleteSourceMaps`
 * when it decides how to treat the bundler's source map setting, so an SDK can give a value that it
 * only knows after it created the plugin. Vite passes the name of an environment with its own
 * `build.sourcemap`, and `undefined` for the top-level `build.sourcemap`.
 */
export type InternalOptions = Omit<Options, 'sourcemaps'> & {
  sourcemaps?: NonNullable<Options['sourcemaps']> & {
    /**
     * - `true`: the SDK turned the source maps on, so the plugin removes every source map, also those of
     *   CSS and of chunks that the upload leaves out.
     * - `false`: the plugin keeps the source maps.
     * - `undefined`: the plugin's own rules apply.
     *
     * The user's `sourcemaps.delete` replaces it. The user's `sourcemaps.deleteSourcemapsAfterUpload`
     * decides whether source maps are removed, and `true` here still makes that all of them.
     */
    sdkDeleteSourceMaps?: boolean | ((environment?: string) => boolean | undefined);
    /**
     * The SDK's own files to delete after the upload. The plugin deletes them next to the files of
     * the user's `sourcemaps.filesToDeleteAfterUpload`.
     */
    sdkFilesToDeleteAfterUpload?: string | string[] | Promise<string | string[] | undefined>;
  };
};
