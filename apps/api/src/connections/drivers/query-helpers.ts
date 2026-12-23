/**
 * Small helpers shared by the drivers' dry run and row-capped execution
 * (DA2.11). They never decide whether a statement is read-only: that is the
 * shared validator's job (read-only-sql.ts), which always runs first.
 */

/**
 * The first keyword of a statement, upper-cased, after leading whitespace,
 * comments and opening parentheses. Returns '' when there is none.
 */
export function leadingKeyword(sql: string): string {
  let s = sql;
  for (;;) {
    s = s.trimStart();
    if (s.startsWith('--')) {
      const nl = s.indexOf('\n');
      s = nl < 0 ? '' : s.slice(nl + 1);
    } else if (s.startsWith('/*')) {
      const end = s.indexOf('*/');
      s = end < 0 ? '' : s.slice(end + 2);
    } else if (s.startsWith('(')) {
      s = s.slice(1);
    } else {
      break;
    }
  }
  const match = /^[A-Za-z_]+/.exec(s);
  return match ? match[0].toUpperCase() : '';
}

/**
 * Whether a statement is a query the warehouse can dry-run with EXPLAIN.
 * Discovery statements (EXPLAIN, SHOW, DESCRIBE) are not: EXPLAIN SHOW is a
 * syntax error. `extraLeading` adds dialect forms such as DuckDB's FROM-first.
 */
export function isDryRunnable(sql: string, extraLeading: string[] = []): boolean {
  return ['SELECT', 'WITH', 'VALUES', ...extraLeading].includes(leadingKeyword(sql));
}

/** Removes trailing semicolons and whitespace so the statement can be embedded. */
export function stripTrailingSemicolons(sql: string): string {
  return sql.replace(/[\s;]+$/, '');
}

/** The message of an unknown error value. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A failed dry run: the engine's message and, when the client library sets one, its error code. */
export function validationFailure(err: unknown): { ok: false; error: string; code?: string } {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return {
    ok: false,
    error: errorMessage(err),
    ...(typeof code === 'string' || typeof code === 'number' ? { code: String(code) } : {}),
  };
}
