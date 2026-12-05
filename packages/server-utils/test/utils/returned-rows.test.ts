import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { describe, expect, it, vi } from 'vitest';
import { setMysqlReturnedRows } from '../../src/utils/returned-rows';

const createSpan = () => ({ setAttribute: vi.fn() }) as unknown as Span;

class OkPacket {
  public fieldCount = 0;
  public insertId = 0;
  public constructor(public affectedRows: number) {}
}

describe('setMysqlReturnedRows', () => {
  it.each([
    ['a read', [{ id: 1 }, { id: 2 }], 2],
    ['an empty read', [], 0],
    [
      'a read with rowsAsArray',
      [
        [1, 'a'],
        [2, 'b'],
        [3, 'c'],
      ],
      3,
    ],
    ['a read with rowsAsArray and a date column', [[new Date(), 1]], 1],
    ['a write, which returns no rows', new OkPacket(5), 0],
    ['a multi-statement query, summed', [[{ id: 1 }, { id: 2 }], new OkPacket(4), [{ id: 3 }]], 3],
    ['a multi-statement query with an empty read', [[], new OkPacket(1)], 0],
    ['a multi-statement query with rowsAsArray', [[[1], [2]], [[3]]], 3],
    [
      'a read of a column named affectedRows',
      [
        { id: 1, affectedRows: 3 },
        { id: 2, affectedRows: 0 },
      ],
      2,
    ],
  ])('records the returned rows of %s', (_, result, expected) => {
    const span = createSpan();

    setMysqlReturnedRows(span, result);

    expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, expected);
  });

  describe('with the sql', () => {
    const jsonRowsAsArray = [
      [{ a: 1 }, [1]],
      [{ a: 2 }, [2]],
    ];

    it.each([
      ['a rowsAsArray read whose cells are all JSON', 'SELECT doc, tags FROM t', jsonRowsAsArray, 2],
      ['a multi-statement query', 'SELECT 1; SELECT 2', [[[1]], [[2], [3]]], 3],
      ['a CALL, which ends with a write result', 'CALL p()', [[{ id: 1 }, { id: 2 }], new OkPacket(0)], 2],
      ['a statement with a trailing semicolon', 'SELECT doc, tags FROM t;', jsonRowsAsArray, 2],
    ])('records the returned rows of %s', (_, sql, result, expected) => {
      const span = createSpan();

      setMysqlReturnedRows(span, result, sql);

      expect(span.setAttribute).toHaveBeenCalledWith(DB_RESPONSE_RETURNED_ROWS, expected);
    });
  });

  it.each([
    ['no result', undefined],
    ['an unknown result', { foo: 'bar' }],
  ])('records nothing for %s', (_, result) => {
    const span = createSpan();

    setMysqlReturnedRows(span, result);

    expect(span.setAttribute).not.toHaveBeenCalled();
  });
});
