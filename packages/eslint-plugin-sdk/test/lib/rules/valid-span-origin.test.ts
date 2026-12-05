import { RuleTester } from 'eslint';
import { describe, test } from 'vitest';
// @ts-expect-error untyped module
import rule from '../../../src/rules/valid-span-origin';

describe('valid-span-origin', () => {
  test('ruleTester', () => {
    const ruleTester = new RuleTester({
      parserOptions: {
        ecmaVersion: 2020,
      },
    });

    ruleTester.run('valid-span-origin', rule, {
      valid: [
        { code: "({ [SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN]: 'auto.queue.kafkajs.producer' });" },
        { code: "({ [SENTRY_ORIGIN]: 'auto.http.node' });" },
        { code: "({ 'sentry.origin': 'manual' });" },
        { code: "span.setAttribute(SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN, 'auto.db.pg');" },
        { code: '({ [SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN]: origin });' },
        { code: "({ origin: 'not.checked' });" },
        { code: "span.setAttribute('other', 'a-b');" },
        { code: "({ [SENTRY_ORIGIN]: 'auto.ui.angular' });" },
        { code: "({ [SENTRY_ORIGIN]: 'auto' });" },
      ],
      invalid: [
        {
          code: "({ [SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN]: 'auto.http.node.server.extra' });",
          errors: [{ messageId: 'badFormat' }],
        },
        {
          code: "({ [SENTRY_ORIGIN]: 'auto.http.my-lib' });",
          errors: [{ messageId: 'badFormat' }],
        },
        {
          code: "({ 'sentry.origin': 'node.http' });",
          errors: [{ messageId: 'badFormat' }],
        },
        {
          code: "({ [SENTRY_ORIGIN]: 'auto.kafkajs.producer' });",
          errors: [{ messageId: 'badCategory', data: { origin: 'auto.kafkajs.producer', category: 'kafkajs' } }],
        },
        {
          code: "span.setAttribute('sentry.origin', 'auto.http..node');",
          errors: [{ messageId: 'badFormat' }],
        },
        {
          code: "({ [SEMANTIC_ATTRIBUTE_SENTRY_ORIGIN]: 'auto.db.otel.mongo' });",
          errors: [{ messageId: 'toolingPart', data: { origin: 'auto.db.otel.mongo', part: 'otel' } }],
        },
      ],
    });
  });
});
