import MagicString from 'magic-string';

/** One change to a module. Positions refer to the original source. */
export interface Edit {
  start: number;
  /** Equal to `start` when the edit only adds text. */
  end: number;
  text: string;
  /** Set when the text goes to the start or the end of the module. */
  edge?: 'prepend' | 'append';
  /** The rule that made the edit, set by the rewriter after the rule ran. */
  rule?: string;
}

/** The methods a rule changes a module with. */
export interface EditList {
  edits: Edit[];
  /** Adds text before the character at `offset`, after earlier inserts. */
  insert(offset: number, text: string): void;
  /**
   * Replaces a range. An insert at either end of the range stays. A second
   * replace of the same range by the same rule replaces the first.
   */
  replace(start: number, end: number, text: string): void;
  remove(start: number, end: number): void;
  /** Adds text before all other text, and before earlier prepends. */
  prepend(text: string): void;
  /** Adds text after all other text. */
  append(text: string): void;
}

export function createEditList(codeLength: number): EditList {
  const edits: Edit[] = [];
  const replace = (start: number, end: number, text: string): void => {
    const earlier = edits.find(edit => !edit.rule && edit.start === start && edit.end === end && start < end);
    if (earlier) {
      earlier.text = text;
    } else {
      edits.push({ start, end, text });
    }
  };
  return {
    edits,
    insert: (offset, text) => void edits.push({ start: offset, end: offset, text }),
    replace,
    remove: (start, end) => replace(start, end, ''),
    prepend: text => void edits.push({ start: 0, end: 0, text, edge: 'prepend' }),
    append: text => void edits.push({ start: codeLength, end: codeLength, text, edge: 'append' }),
  };
}

/**
 * The first edit that an edit from index `from` on overlaps. Two edits
 * overlap when one replaces a range and the other changes text inside it.
 */
export function findOverlap(edits: Edit[], from: number): Edit | undefined {
  const ranges = edits.filter(isRange);
  if (ranges.length === 0) return undefined;

  for (const edit of edits.slice(from)) {
    const overlapped = (isRange(edit) ? edits : ranges).find(
      other => other !== edit && edit.start < other.end && other.start < edit.end,
    );
    if (overlapped) return overlapped;
  }
  return undefined;
}

/** The MagicString methods that {@link applyEditsTo} calls. */
export interface EditTarget {
  overwrite(start: number, end: number, content: string): unknown;
  remove(start: number, end: number): unknown;
  appendLeft(index: number, content: string): unknown;
  prepend(content: string): unknown;
  append(content: string): unknown;
}

/** Edits must not overlap. See {@link findOverlap}. */
export function applyEdits(code: string, edits: Edit[]): MagicString {
  const ms = new MagicString(code);
  applyEditsTo(ms, edits);
  return ms;
}

/** Applies the edits to a MagicString of the unchanged module. */
export function applyEditsTo(ms: EditTarget, edits: Edit[]): void {
  // Ranges go first. MagicString drops an insert at the end of a range
  // that is replaced after the insert.
  for (const edit of edits) {
    if (!isRange(edit)) continue;
    if (edit.text) {
      ms.overwrite(edit.start, edit.end, edit.text);
    } else {
      ms.remove(edit.start, edit.end);
    }
  }
  for (const edit of edits) {
    if (isRange(edit)) continue;
    if (edit.edge === 'prepend') {
      ms.prepend(edit.text);
    } else if (edit.edge === 'append') {
      ms.append(edit.text);
    } else {
      ms.appendLeft(edit.start, edit.text);
    }
  }
}

function isRange(edit: Edit): boolean {
  return edit.start < edit.end;
}
