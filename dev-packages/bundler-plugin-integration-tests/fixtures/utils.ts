import type { ExecSyncOptions } from "node:child_process";
import { execSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const DEBUG = !!process.env["DEBUG"];
const CURRENT_SHA = execSync("git rev-parse HEAD", { encoding: "utf-8" }).trim();

// CI runs Vitest on a newer Node version than some of the ones it tests, so ask the `node` binary that runs the bundlers.
export const BUNDLER_NODE_VERSION = execSync("node -p process.version", { encoding: "utf-8" }).trim();

type SourceMap = {
  sources: string[];
  sourcesContent: string[];
};

export function runBundler(command: string, opt: ExecSyncOptions, outDir?: string): void {
  if (outDir) {
    // The `sentry` CLI dependency is overridden with a recording stub (fixtures/sentry-stub) that
    // writes the invoked args to `sentry-cli-mock.json` instead of talking to Sentry.
    opt.env = { ...opt.env, SENTRY_TEST_OUT_DIR: outDir };
  }

  execSync(command, { stdio: DEBUG ? "inherit" : "ignore", ...opt });
}

export function readAllFiles(
  directory: string,
  customReplacer?: (content: string) => string
): Record<string, string> {
  const files: Record<string, string> = {};

  function readDirRecursive(currentDir: string, relativePath = ""): void {
    const entries = readdirSync(currentDir);

    for (const entry of entries) {
      const fullPath = join(currentDir, entry);
      const stat = statSync(fullPath);
      const relativeFilePath = relativePath ? join(relativePath, entry) : entry;

      if (stat.isDirectory()) {
        // Recursively read subdirectories
        readDirRecursive(fullPath, relativeFilePath);
      } else if (stat.isFile()) {
        let contents = readFileSync(fullPath, "utf-8");
        // We replace the current SHA with a placeholder to make snapshots deterministic
        contents = contents
          .replaceAll(CURRENT_SHA, "CURRENT_SHA")
          .replaceAll(/"nodeVersion":\d+/g, `"nodeVersion":"NODE_VERSION"`)
          .replaceAll(/"nodeVersion": \d+/g, `"nodeVersion":"NODE_VERSION"`)
          .replaceAll(/nodeVersion:\d+/g, `nodeVersion:"NODE_VERSION"`)
          .replaceAll(/nodeVersion: \d+/g, `nodeVersion:"NODE_VERSION"`)
          .replaceAll(process.cwd().replace(/\\/g, "/"), "");

        if (customReplacer) {
          contents = customReplacer(contents);
        }

        // Normalize Windows stuff in .map paths
        if (entry.endsWith(".map")) {
          const map = JSON.parse(contents) as SourceMap;
          map.sources = map.sources.map((c) => c.replace(/\\/g, "/"));
          map.sourcesContent = map.sourcesContent.map((c) => c.replace(/\r\n/g, "\n"));
          contents = JSON.stringify(map);
        } else if (entry === "sentry-cli-mock.json") {
          // Remove the temporary directory path too
          contents = contents.replace(
            /"[^"]+sentry-bundler-plugin-upload[^"]*"/g,
            '"sentry-bundler-plugin-upload-path"'
          );
        } else if (entry === "sentry-telemetry.json") {
          // Remove the temporary directory path too
          contents = contents
            .replace(
              /\d{4}-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d:[0-5]\d\.\d+([+-][0-2]\d:[0-5]\d|Z)/g,
              "TIMESTAMP"
            )
            .replace(/[a-f0-9]{32}/g, "UUID")
            .replace(/"[a-f0-9]{16}"/g, '"SHORT_UUID"')
            .replaceAll(BUNDLER_NODE_VERSION, "NODE_VERSION")
            .replace(/"ci":false/g, '"ci":true')
            .replace(/"platform":".+?"/g, '"platform":"PLATFORM"')
            .replace(/"duration":[\d.]+/g, '"duration":DURATION')
            .replace(/"start_timestamp":[\d.]+/g, '"start_timestamp":START_TIMESTAMP')
            .replace(/"timestamp":[\d.]+/g, '"timestamp":TIMESTAMP')
            .replace(/"release":"[\d.]+(?:-[\w.]+)?"/g, '"release":"PLUGIN_VERSION"')
            // Normalize the Sentry SDK version (from the bundled-out, now-external `@sentry/core`).
            // It tracks the live monorepo version and would otherwise rot this snapshot on every release.
            .replace(/"version":"[\d.]+(?:-[\w.]+)?"/g, '"version":"SDK_VERSION"')
            .replace(/"sample_rand":"\d.?\d*"/g, '"sample_rand":"SAMPLE_RAND"');
        } else {
          // Normalize Windows line endings for cross-platform snapshots
          contents = contents.replace(/\r\n/g, "\n");
          // Normalize debug IDs to make snapshots deterministic across environments
          contents = contents.replace(
            /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
            "00000000-0000-0000-0000-000000000000"
          );
        }
        // Use forward slashes for consistent cross-platform keys
        files[relativeFilePath.replace(/\\/g, "/")] = contents;
      }
    }
  }

  readDirRecursive(directory);
  return files;
}

const tempDirs: string[] = [];

export function createTempDir(): string {
  const tempDir = mkdtempSync(join(tmpdir(), `sentry-bundler-plugin-${randomUUID()}`));
  tempDirs.push(tempDir);
  return tempDir;
}

process.on("exit", () => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * Runs a callback with a fake Sentry server running on an auto-allocated port.
 * The server returns 503 errors for all requests.
 * Automatically starts and stops the server.
 * The allocated port is passed to the callback.
 */
export async function withFakeSentryServer(
  callback: (port: string) => void | Promise<void>
): Promise<void> {
  const { createServer } = await import("node:http");

  const server = createServer((req, res) => {
    if (DEBUG) {
      // eslint-disable-next-line no-console
      console.log("[FAKE SENTRY] incoming request", req.url);
    }
    res.statusCode = 503;
    res.end("Error: Sentry unreachable");
  });

  // Listen on port 0 to get an auto-allocated port
  await new Promise<void>((resolve) => {
    server.listen(0, () => {
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Failed to get server port");
  }
  const port = address.port.toString();

  if (DEBUG) {
    // eslint-disable-next-line no-console
    console.log(`[FAKE SENTRY] running on http://localhost:${port}/`);
  }

  try {
    await callback(port);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  }
}

type IntegrityCheck = {
  html: string;
  url: string;
  integrity: string;
  valid: boolean;
  source: string;
};

/**
 * Checks every `integrity` attribute in the HTML files of `outDir` against
 * the bytes of the file it points to, the same way a browser does.
 */
export function checkSubresourceIntegrity(outDir: string): IntegrityCheck[] {
  const checks: IntegrityCheck[] = [];
  const htmlFiles = Object.keys(readAllFiles(outDir)).filter((f) => f.endsWith(".html"));

  for (const html of htmlFiles) {
    const content = readFileSync(join(outDir, html), "utf-8");
    for (const [tag] of content.matchAll(/<(?:script|link)\b[^>]*>/gi)) {
      const integrity = tag.match(/\sintegrity="([^"]+)"/i)?.[1];
      const url = tag.match(/\s(?:src|href)="([^"]+)"/i)?.[1];
      if (!integrity || !url) {
        continue;
      }

      const path = url.startsWith("/") ? join(outDir, url) : join(outDir, dirname(html), url);
      const bytes = readFileSync(path);
      const hashes = integrity.split(/\s+/);
      const valid = hashes.some((hash) => {
        const algorithm = hash.split("-")[0] as string;
        return hash === `${algorithm}-${createHash(algorithm).update(bytes).digest("base64")}`;
      });

      checks.push({ html, url, integrity, valid, source: bytes.toString("utf-8") });
    }
  }

  return checks;
}
