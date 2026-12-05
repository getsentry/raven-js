import { RuleTester } from 'eslint';
import { describe, test } from 'vitest';
// @ts-expect-error untyped module
import rule from '../../../src/rules/no-mock-calls-assertions';

describe('no-mock-calls-assertions', () => {
  test('ruleTester', () => {
    const ruleTester = new RuleTester({
      parserOptions: {
        ecmaVersion: 2020,
      },
    });

    ruleTester.run('no-mock-calls-assertions', rule, {
      valid: [
        { code: "expect(spy).toHaveBeenCalledWith('a');" },
        { code: 'expect(spy).toHaveBeenCalledTimes(2);' },
        { code: 'expect(new Set(spy.mock.calls.flat()).size).toBe(1);' },
        { code: "expect(spy.mock.calls.filter(([hook]) => hook === 'flush')).toHaveLength(1);" },
        { code: 'expect(spy.mock.calls).toEqual([]);' },
        { code: 'expect(calls[0]).toBe(1);' },
        { code: 'const [arg] = spy.mock.calls[0]; foo(arg);' },
      ],
      invalid: [
        {
          code: "expect(spy.mock.calls[0]?.[0]).toBe('a');",
          errors: [{ messageId: 'callArgs', data: { read: 'calls[n]' } }],
        },
        {
          code: 'expect(spy.mock.calls[0]).toEqual([1, 2]);',
          errors: [{ messageId: 'callArgs', data: { read: 'calls[n]' } }],
        },
        {
          code: 'expect(spy.mock.calls?.[0]?.[0]?.[1]).toMatchObject({});',
          errors: [{ messageId: 'callArgs', data: { read: 'calls[n]' } }],
        },
        {
          code: "expect(spy.mock.calls[0][0].attributes['k']).toBeUndefined();",
          errors: [{ messageId: 'callArgs', data: { read: 'calls[n]' } }],
        },
        {
          code: 'expect(spy.mock.lastCall?.[0]).not.toHaveProperty("release");',
          errors: [{ messageId: 'callArgs', data: { read: 'lastCall' } }],
        },
        {
          code: 'expect(spy.mock.calls.length).toBe(1);',
          errors: [{ messageId: 'callCount' }],
        },
      ],
    });
  });
});
