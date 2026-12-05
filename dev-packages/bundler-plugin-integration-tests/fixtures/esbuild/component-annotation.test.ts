import { expect } from "vitest";
import { test } from "./utils";

test(import.meta.url, ({ runBundler, readOutputFiles }) => {
  runBundler();
  expect(readOutputFiles()).toMatchInlineSnapshot(`
    {
      "app.js": "// _sentry-injection-stub
    !(function() {
      try {
        var e = "undefined" != typeof globalThis ? globalThis : "undefined" != typeof window ? window : "undefined" != typeof global ? global : "undefined" != typeof self ? self : {};
        e.SENTRY_RELEASE = { id: "CURRENT_SHA" };
      } catch (e2) {
      }
    })();

    // sentry-debug-id-stub:_sentry-debug-id-injection-stub?sentry-module-id=00000000-0000-0000-0000-000000000000
    !(function() {
      try {
        var e = "undefined" != typeof globalThis ? globalThis : "undefined" != typeof window ? window : "undefined" != typeof global ? global : "undefined" != typeof self ? self : {};
        var n = new e.Error().stack;
        n && (e._sentryDebugIds = e._sentryDebugIds || {}, e._sentryDebugIds[n] = "00000000-0000-0000-0000-000000000000", e._sentryDebugIdIdentifier = "sentry-dbid-00000000-0000-0000-0000-000000000000");
      } catch (e2) {
      }
    })();

    // src/component-a.jsx
    import { jsx } from "react/jsx-runtime";
    function ComponentA() {
      return /* @__PURE__ */ jsx("span", { "data-sentry-component": "ComponentA", "data-sentry-source-file": "component-a.jsx", children: "Component A" });
    }

    // src/app.jsx
    import { jsx as jsx2, jsxs } from "react/jsx-runtime";
    function App() {
      return /* @__PURE__ */ jsxs("span", { "data-sentry-component": "App", "data-sentry-source-file": "app.jsx", children: [
        /* @__PURE__ */ jsx2(ComponentA, { "data-sentry-element": "ComponentA", "data-sentry-source-file": "app.jsx" }),
        ";"
      ] });
    }

    // src/app.jsx?sentryDebugIdProxy=true
    var app_default = App;
    export {
      app_default as default
    };
    ",
    }
  `);
});
