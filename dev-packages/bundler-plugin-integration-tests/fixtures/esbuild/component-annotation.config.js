import * as esbuild from "esbuild";
import { sentryEsbuildPlugin } from "@sentry/bundler-plugins/esbuild";
import { sentryConfig } from "../configs/component-annotation.config.js";

await esbuild.build({
  entryPoints: ["./src/app.jsx"],
  bundle: true,
  outfile: "./out/component-annotation/app.js",
  // We exclude these to keep the snapshot small
  external: ["react", "react/jsx-runtime"],
  jsx: "automatic",
  minify: false,
  format: "esm",
  plugins: [sentryEsbuildPlugin(sentryConfig)],
});
