import { createHash } from "node:crypto";

// Rollup has no maintained SRI plugin. Like the archived
// `rollup-plugin-sri`, this hashes the final chunks in `generateBundle`,
// the last step before Rollup writes them, and emits the HTML.
export function sriHtmlPlugin() {
  return {
    name: "sri-html",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const scripts = Object.values(bundle)
          .filter((output) => output.type === "chunk" && output.isEntry)
          .map((chunk) => {
            const integrity = `sha384-${createHash("sha384").update(chunk.code).digest("base64")}`;
            return `<script type="module" src="${chunk.fileName}" integrity="${integrity}" crossorigin="anonymous"></script>`;
          });
        this.emitFile({
          type: "asset",
          fileName: "index.html",
          source: `<!doctype html><html><head>${scripts.join("")}</head></html>`,
        });
      },
    },
  };
}
