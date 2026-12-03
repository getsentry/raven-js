# Rules for all Sentry SDKs

Each rule applies to SDK source code. The repo's `REVIEW-RULES.md` gives the safe path in that repo, and the checks for tests.

## The SDK does not break the app

- Flag SDK code that can throw into user code, reject a promise that the user does not handle, block the app, or change what a wrapped function returns or throws. On an unsupported or old environment the SDK degrades to a no-op. If that is not possible, the break shows at install or build time, not at run time. [Degrade gracefully](https://develop.sentry.dev/sdk/getting-started/philosophy/#degrade-gracefully)
- Flag debug output, sampling overrides, or feature flags that a change turns on in the default config. [Trust is #1](https://develop.sentry.dev/sdk/getting-started/philosophy/#trust-is-1)

## Errors

- Flag a capture of an exception that the SDK itself threw, or that a user callback threw (`beforeSend`, `tracesSampler`, and similar hooks). It can loop and take down the process. The safe path: catch it and write an error-level SDK log. [Never capture your own exceptions](https://develop.sentry.dev/sdk/getting-started/principles/#never-capture-your-own-exceptions)
- In instrumented code, an error goes on to the user, and the global handlers capture it if nobody handles it. Flag instrumentation that swallows an error without a capture, and instrumentation that captures an error that still goes on to the user (two events for one error).
- The mechanism `type` names the integration and the part that caught the exception, in the same form as the span origin, and matches the origin of the span around it. [Exception mechanism](https://develop.sentry.dev/sdk/telemetry/errors/#exception-mechanism)

## Data collection

- Flag new collected data (request or response bodies, headers, cookies, URL queries, user data, database query text, GraphQL variables, gen AI inputs and outputs) that does not follow the data collection options, or that turns collection on when an option turns it off. [Data collection](https://develop.sentry.dev/sdk/foundations/client/data-collection/)

## Spans and traces

- Span origin: `<type>.<category>.<integration_name>.<integration_part>`, at most four parts, no skipped part, only `[a-zA-Z0-9_]` in a part. `type` is `auto` or `manual`. `category` is the span op category, not a library name. No tooling names such as `otel`. [Trace origin](https://develop.sentry.dev/sdk/telemetry/traces/trace-origin/)
- Span op: lower case, `snake_case` parts, `.` between parts. [Span operations](https://develop.sentry.dev/sdk/telemetry/traces/span-operations/)
- Each separate unit of work (an incoming request, a consumed message, a scheduled job run) continues the incoming trace or starts a new one. Flag code where unrelated units share one trace, or where an incoming trace is dropped. [Trace propagation](https://develop.sentry.dev/sdk/foundations/trace-propagation/)

## Public API and dependencies

- Flag the removal or a signature change of a public export, or a changed default, without a deprecation first or a migration note. Internal removals are fine. [Deprecating an API](https://develop.sentry.dev/sdk/getting-started/playbooks/sdk-lifecycle/deprecating-an-api/), [Breaking changes](https://develop.sentry.dev/sdk/getting-started/playbooks/sdk-lifecycle/breaking-changes/)
- Flag a raised minimum runtime version, or a dropped platform, without a changelog or migration note.
- Flag a new runtime dependency of the base SDK. An optional dependency of one integration is fine. [Dependencies cost](https://develop.sentry.dev/sdk/getting-started/philosophy/#dependencies-cost)
