import { sentryRollupPlugin } from "@sentry/bundler-plugins/rollup";
import { defineConfig } from "rolldown";
import { sriHtmlPlugin } from "../configs/sri-rollup-plugin.js";
import { sentryConfig } from "../configs/sri-upload.config.js";

export default defineConfig({
  input: "src/dynamic-import.js",
  output: {
    dir: "out/sri-upload",
    format: "es",
    sourcemap: true,
  },
  plugins: [sriHtmlPlugin(), sentryRollupPlugin(sentryConfig)],
});
