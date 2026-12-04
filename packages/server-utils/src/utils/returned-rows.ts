import { DB_RESPONSE_RETURNED_ROWS } from '@sentry/conventions/attributes';
import type { Span } from '@sentry/core';
import { isObjectLike, isPlainObject } from '@sentry/core';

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

/**
 * Sets `db.response.returned_rows` from a mysql/mysql2 query result: the rows array of a read, or the
 * `OkPacket`/`ResultSetHeader` of a write, which returns no rows. A multi-statement query results in
 * an array of those, summed. Sets nothing for anything else.
 *
 * Pass the `sql` when rows may be arrays (mysql2's `rowsAsArray`).
 */
export function setMysqlReturnedRows(span: Span, result: unknown, sql?: string): void {
  const statements = isMultiStatementResult(result, sql) ? result : [result];
  let total = 0;
  for (const statement of statements) {
    if (Array.isArray(statement)) {
      total += statement.length;
    } else if (!isMysqlWriteResult(statement)) {
      return;
    }
  }
  span.setAttribute(DB_RESPONSE_RETURNED_ROWS, total);
}

// `OkPacket` (mysql) and `ResultSetHeader` (mysql2) both carry these. A row only matches if the query
// selects columns with these names, so check all three, not just `affectedRows`.
function isMysqlWriteResult(result: unknown): boolean {
  if (!isObjectLike(result)) {
    return false;
  }
  const { fieldCount, affectedRows } = result as { fieldCount?: unknown; affectedRows?: unknown };
  return fieldCount === 0 && typeof affectedRows === 'number' && 'insertId' in result;
}

// A single read results in an array of row objects, or of row arrays with mysql2's `rowsAsArray`.
// An array whose entries are all write results or arrays of rows is one result per statement, unless
// it's a `rowsAsArray` read whose cells are all JSON objects or arrays. The `sql` tells those apart:
// only a query with several statements, or a `CALL`, whose results end with a write result, results
// in several.
function isMultiStatementResult(result: unknown, sql: string | undefined): result is unknown[] {
  return (
    Array.isArray(result) &&
    result.length > 0 &&
    result.every(
      statement =>
        (isMysqlWriteResult(statement) && !Array.isArray(statement)) ||
        (Array.isArray(statement) && statement.every(row => isPlainObject(row) || Array.isArray(row))),
    ) &&
    (sql === undefined || HAS_SEVERAL_STATEMENTS.test(sql) || result.some(isMysqlWriteResult))
  );
}

const HAS_SEVERAL_STATEMENTS = /;\s*\S/;
