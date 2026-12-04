import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { isObjectLike } from '@sentry/core';

/**
 * Sets `db.response.returned_rows` from a pg-style result (`{ rowCount, rows, fields }`), or an array of
 * them (one per statement of a multi-statement query), summed. Sets nothing when no count is known.
 */
export function setReturnedRows(span: Span, results: unknown): void {
  const counts = (Array.isArray(results) ? results : [results])
    .map(getRowCount)
    .filter((count): count is number => count !== undefined);
  if (counts.length) {
    span.setAttribute(
      DB_RESPONSE_RETURNED_ROWS,
      counts.reduce((sum, count) => sum + count, 0),
    );
  }
}

function getRowCount(result: unknown): number | undefined {
  if (!isObjectLike(result)) {
    return undefined;
  }
  const { rowCount, rows, fields } = result as { rowCount?: unknown; rows?: unknown; fields?: unknown };
  // `rowCount` is the server's count, which for a write without `RETURNING` is the rows it affected, not
  // rows it returned. Only a result with columns returned rows, and `rowCount` still counts them when
  // `row` listeners keep them out of `rows`.
  if (Array.isArray(fields) && fields.length && typeof rowCount === 'number') {
    return rowCount;
  }
  return Array.isArray(rows) ? rows.length : undefined;
}
