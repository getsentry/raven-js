/**
 * @fileoverview eslint plugins for Sentry SDKs
 * @author Abhijeet Prasad
 */
'use strict';

// ------------------------------------------------------------------------------
// Plugin Definition
// ------------------------------------------------------------------------------

module.exports = {
  rules: {
    'no-eq-empty': require('./rules/no-eq-empty'),
    'no-class-field-initializers': require('./rules/no-class-field-initializers'),
    'no-unguarded-debug-logs': require('./rules/no-unguarded-debug-logs'),
    'no-regexp-constructor': require('./rules/no-regexp-constructor'),
    'no-focused-tests': require('./rules/no-focused-tests'),
    'no-skipped-tests': require('./rules/no-skipped-tests'),
    'no-unsafe-random-apis': require('./rules/no-unsafe-random-apis'),
    'no-unsandboxed-console': require('./rules/no-unsandboxed-console'),
    'require-exception-mechanism': require('./rules/require-exception-mechanism'),
    'no-unfiltered-url-attributes': require('./rules/no-unfiltered-url-attributes'),
    'no-unguarded-span-apis': require('./rules/no-unguarded-span-apis'),
    'require-timer-unref': require('./rules/require-timer-unref'),
    'no-unsafe-html-writes': require('./rules/no-unsafe-html-writes'),
    'require-define-integration': require('./rules/require-define-integration'),
    'valid-span-origin': require('./rules/valid-span-origin'),
    'no-mock-calls-assertions': require('./rules/no-mock-calls-assertions'),
  },
};
