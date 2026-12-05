'use strict';

/**
 * Checks literal `sentry.origin` values against the trace origin spec:
 * https://develop.sentry.dev/sdk/telemetry/traces/trace-origin/
 *
 * Only string literals are checked. The category must be a span op
 * category (`auto.queue.kafkajs.producer`, not `auto.kafkajs.producer`),
 * but it need not match the op of the same span.
 */

const ORIGIN_KEYS = new Set(['SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN', 'SENTRY_ORIGIN', 'sentry.origin']);
const ORIGIN_FORMAT = /^(auto|manual)(\.[a-zA-Z0-9_]+){0,3}$/;
const TOOLING_PARTS = new Set(['otel', 'orchestrion']);

// Span op categories from https://develop.sentry.dev/sdk/telemetry/traces/span-operations/
const CATEGORIES = new Set([
  'ai',
  'app',
  'browser',
  'cache',
  'console',
  'db',
  'event',
  'file',
  'function',
  'graphql',
  'grpc',
  'http',
  'log',
  'mark',
  'measure',
  'middleware',
  'navigation',
  'object',
  'pageload',
  'queue',
  'resource',
  'rpc',
  'serialize',
  'socket',
  'subprocess',
  'template',
  'topic',
  'ui',
  'view',
  'websocket',
  // TODO(v12): Rename the `auto.faas.cloudflare.*` origins to
  // `auto.function.cloudflare.*`, as AWS and GCP use, and drop this entry.
  // `faas` is not a span op category, but renaming an origin breaks user
  // queries that match it, so it waits for a major.
  'faas',
]);

function getKeyName(node, computed) {
  if (computed && node.type === 'Identifier') {
    return node.name;
  }
  if (node.type === 'Literal' && typeof node.value === 'string') {
    return node.value;
  }
  return undefined;
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Enforce the trace origin format for literal `sentry.origin` values.',
    },
    schema: [],
    messages: {
      badFormat:
        "Span origin '{{origin}}' must be '<type>.<category>.<integration_name>.<integration_part>': type 'auto' or 'manual', at most four parts, only [a-zA-Z0-9_] in a part. See https://develop.sentry.dev/sdk/telemetry/traces/trace-origin/",
      toolingPart:
        "Span origin '{{origin}}' names tooling ('{{part}}'). The origin identifies the integration, not how it is built.",
      badCategory:
        "Span origin '{{origin}}' has category '{{category}}', which is not a span op category. See https://develop.sentry.dev/sdk/telemetry/traces/span-operations/",
    },
  },
  create(context) {
    function check(valueNode) {
      if (!valueNode || valueNode.type !== 'Literal' || typeof valueNode.value !== 'string') {
        return;
      }
      const origin = valueNode.value;
      if (!ORIGIN_FORMAT.test(origin)) {
        context.report({ node: valueNode, messageId: 'badFormat', data: { origin } });
        return;
      }
      const parts = origin.split('.');
      const category = parts[1];
      if (category !== undefined && !CATEGORIES.has(category)) {
        context.report({ node: valueNode, messageId: 'badCategory', data: { origin, category } });
        return;
      }
      const part = parts.find(p => TOOLING_PARTS.has(p));
      if (part) {
        context.report({ node: valueNode, messageId: 'toolingPart', data: { origin, part } });
      }
    }

    return {
      Property(node) {
        if (ORIGIN_KEYS.has(getKeyName(node.key, node.computed))) {
          check(node.value);
        }
      },
      // span.setAttribute(SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN, '...')
      CallExpression(node) {
        const callee = node.callee;
        if (
          callee.type === 'MemberExpression' &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'setAttribute' &&
          node.arguments.length >= 2 &&
          ORIGIN_KEYS.has(getKeyName(node.arguments[0], true))
        ) {
          check(node.arguments[1]);
        }
      },
    };
  },
};
