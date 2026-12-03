<p align="center">
  <a href="https://sentry.io/?utm_source=github&utm_medium=logo" target="_blank">
    <picture>
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-logo-white.png" media="(prefers-color-scheme: dark)" />
      <source srcset="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" media="(prefers-color-scheme: light), (prefers-color-scheme: no-preference)" />
      <img src="https://sentry-brand.storage.googleapis.com/sentry-wordmark-dark-280x84.png" alt="Sentry" width="280">
    </picture>
  </a>
</p>

# Sentry Helpers for MCP Servers

[![npm version](https://img.shields.io/npm/v/@sentry/mcp.svg)](https://www.npmjs.com/package/@sentry/mcp)
[![npm dm](https://img.shields.io/npm/dm/@sentry/mcp.svg)](https://www.npmjs.com/package/@sentry/mcp)
[![npm dt](https://img.shields.io/npm/dt/@sentry/mcp.svg)](https://www.npmjs.com/package/@sentry/mcp)

Helpers for MCP servers instrumented with a Sentry SDK. Works with `@modelcontextprotocol/sdk` 1.23.0 or newer and
`@modelcontextprotocol/server` v2. Older v1 versions can't read the feedback tool's zod v4 schema, so agents can't call
it.

> NOTICE: This package is in beta state and may be subject to breaking changes.

It uses the `@sentry/core` your Sentry SDK already installs. The integrations need an 11.24.0 or newer SDK; everything
else works with any 11.x SDK. With Yarn Plug'n'Play, add `@sentry/core` to your dependencies at the same version as
your SDK.

## Feedback tool

`mcpFeedbackIntegration` adds a tool that lets agents report friction with your server's tools: a missing tool, a tool
that failed, a confusing tool, or an idea. Each report is sent to Sentry as User Feedback, tagged with `feedback.kind`,
`feedback.impact` and `feedback.tool`, and linked to the trace of the tool call.

```js
import * as Sentry from '@sentry/node';
import { mcpFeedbackIntegration } from '@sentry/mcp';

Sentry.init({
  dsn: '__DSN__',
  integrations: [mcpFeedbackIntegration({ serverName: 'Acme' })],
});
```

The tool is added to every MCP SDK `McpServer` that Sentry wraps: automatically when tracing is on in Node, or when you
call `Sentry.wrapMcpServerWithSentry(server)`, as on Cloudflare. A server wrapped before `Sentry.init()` gets the tool
once `init` runs. Without a DSN, no tool is added.

The tool is called `submit_feedback` unless you pass `name`, and `serverName` defaults to the server's title or name. A
server that already has a tool with that name is left as it is.

### Registering the tool yourself

If your server registers tools through its own catalog, or doesn't use the MCP SDK, create the tool and register it
like your other tools:

```js
import { createFeedbackTool } from '@sentry/mcp';

const tool = createFeedbackTool({ serverName: 'Acme' });

server.registerTool(tool.name, tool.config, tool.handler);
```

It takes the same options as `mcpFeedbackIntegration`, except `errorHints`: add `feedbackHint()` to your errors
yourself. For a handler of your own, use `captureAgentFeedback`.

### Pointing agents at the tool

Agents that are stuck rarely go looking for a feedback tool, so `mcpFeedbackIntegration` also adds a hint to the errors of
your other tools: "If this keeps failing after you adjust your request, report it to this server's team with `submit_feedback`." The hint is
an extra text block in the error result, whether the tool returned it, threw, or returned output that fails its
`outputSchema`. Thrown errors are not modified, so Sentry records them as they are, and `structuredContent` is never
touched. Successful results are never modified, and errors that already mention
the feedback tool don't get a second hint.

By default, `shouldHintFeedback` skips failures that are not yours to fix: upstream HTTP 4xx errors (bad input, auth,
rate limits) and JSON-RPC client errors such as invalid params. Build on it to skip more, or turn the hints off:

```js
import { mcpFeedbackIntegration, shouldHintFeedback } from '@sentry/mcp';

mcpFeedbackIntegration({
  errorHints: (toolName, failure) => shouldHintFeedback(failure) && !(failure instanceof CustomError),
});
mcpFeedbackIntegration({ errorHints: false });
```

### Hints on other results

Some results aren't errors but still suggest a problem, like a search that comes back empty. Add the hint to those
yourself with `withFeedbackHint`. It uses the feedback tool's name and `serverName`, and leaves the result unchanged
until Sentry has a client:

```js
import { withFeedbackHint } from '@sentry/mcp';

server.registerTool('search_orders', { ... }, async ({ query }) => {
  const orders = await searchOrders(query);
  const result = { content: [{ type: 'text', text: JSON.stringify(orders) }], structuredContent: { orders } };

  return orders.length ? result : withFeedbackHint(result, 'If this stays empty after you broaden the query');
});
```

`withFeedbackHint` adds the hint as its own text block and leaves `structuredContent` and the existing content alone.
For just the sentence, such as in an error you throw, use `feedbackHint`, which takes the same defaults:

```js
throw new Error(`Index is rebuilding. ${feedbackHint('If this keeps failing after the rebuild')}`);
```

## Support

- [Report a bug](https://github.com/getsentry/sentry-javascript/issues/new/choose)
- [Contributing](https://github.com/getsentry/sentry-javascript/blob/develop/CONTRIBUTING.md)
