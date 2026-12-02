import { describe, expect, it } from 'vitest';
import { applyEdits, createEditList, type EditList, findOverlap } from '../../src/rewriter/edits';

const CODE = 'abcdef';

function render(record: (list: EditList) => void): string {
  const list = createEditList(CODE.length);
  record(list);
  return applyEdits(CODE, list.edits).toString();
}

describe('applyEdits', () => {
  it('applies inserts at one offset in call order', () => {
    expect(
      render(list => {
        list.insert(3, '1');
        list.insert(3, '2');
      }),
    ).toBe('abc12def');
  });

  it('keeps inserts at both ends of a range that is replaced after them', () => {
    expect(
      render(list => {
        list.insert(2, '<');
        list.insert(4, '>');
        list.replace(2, 4, 'X');
      }),
    ).toBe('ab<X>ef');
  });

  it('keeps inserts at both ends of a range that was replaced before them', () => {
    expect(
      render(list => {
        list.replace(2, 4, 'X');
        list.insert(2, '<');
        list.insert(4, '>');
      }),
    ).toBe('ab<X>ef');
  });

  it('keeps an insert at the end of a removed range', () => {
    expect(
      render(list => {
        list.insert(4, '>');
        list.remove(2, 4);
      }),
    ).toBe('ab>ef');
  });

  it('puts a later prepend before an earlier one, and both before an insert at the start', () => {
    expect(
      render(list => {
        list.insert(0, '3');
        list.prepend('2');
        list.prepend('1');
      }),
    ).toBe('123abcdef');
  });

  it('puts appended text after an insert at the end', () => {
    expect(
      render(list => {
        list.append('2');
        list.insert(CODE.length, '1');
      }),
    ).toBe('abcdef12');
  });

  it('lets a second replace of one range take the place of the first', () => {
    const list = createEditList(CODE.length);
    list.replace(2, 4, 'X');
    list.replace(2, 4, 'Y');
    list.remove(0, 1);
    list.remove(0, 1);

    expect(list.edits).toHaveLength(2);
    expect(applyEdits(CODE, list.edits).toString()).toBe('bYef');
  });
});

describe('findOverlap', () => {
  it.each([
    ['an insert inside a replaced range', (list: EditList) => list.insert(3, '!')],
    ['a replace of part of a replaced range', (list: EditList) => list.replace(3, 5, 'Y')],
    ['a remove around a replaced range', (list: EditList) => list.remove(0, 6)],
  ])('finds %s', (_, record) => {
    const list = createEditList(CODE.length);
    list.replace(2, 4, 'X');
    record(list);

    expect(findOverlap(list.edits, 1)).toBe(list.edits[0]);
  });

  it('finds a range that goes around an earlier insert', () => {
    const list = createEditList(CODE.length);
    list.insert(3, '!');
    list.replace(2, 4, 'X');

    expect(findOverlap(list.edits, 1)).toBe(list.edits[0]);
  });

  it('finds nothing for edits that only touch', () => {
    const list = createEditList(CODE.length);
    list.replace(2, 4, 'X');
    list.insert(2, '<');
    list.insert(4, '>');
    list.replace(4, 6, 'Y');
    list.insert(3, '!');
    list.insert(3, '?');
    list.prepend('^');
    list.append('$');

    expect(findOverlap(list.edits.slice(0, 4), 0)).toBeUndefined();
    expect(findOverlap(list.edits.slice(4), 0)).toBeUndefined();
  });

  it('only looks at the edits from the given index on', () => {
    const list = createEditList(CODE.length);
    list.replace(2, 4, 'X');
    list.insert(3, '!');
    list.insert(5, '!');

    expect(findOverlap(list.edits, 2)).toBeUndefined();
  });
});
