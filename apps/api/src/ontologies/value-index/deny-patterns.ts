/**
 * The sensitive-column deny patterns (`dataAgent.valueIndex.denyPatterns`,
 * #738). Pure; no I/O.
 *
 * The one place that tests a name against them. `compileDenyPatterns` returns
 * a matcher, never the expressions, so no caller can test a name without the
 * normalisation: the value index, the test of a dataset query, the profile and
 * describe steps, the drafts and suggestions, the time-flag fix, the suggested
 * questions and the empty-result probe all ask the same function.
 *
 * A name matches when a pattern matches it as written or normalised
 * (`normalizeName`), so a pattern an administrator wrote for the name as it is
 * (`^full name$`, `^E-Mail$`) keeps working, anchors included.
 */

const WORD = /[\p{L}_][\p{L}\p{N}_$]*/gu;
/** Whitespace, hyphens and dashes (also the soft hyphen and the minus sign), dots, and the underscores beside them. */
const SEPARATORS = /[\s\p{Pd}\u00AD\u2212._]+/gu;

/**
 * A name in the spelling the patterns are written for: lower case, each run of
 * spaces, hyphens and dots one `_` (`E-Mail` and `Full  Name` become `e_mail`
 * and `full_name`). A run of underscores only stays as it is.
 */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(SEPARATORS, (run) => (/^_+$/.test(run) ? run : '_'));
}

/**
 * The names a SQL expression holds: each word, and each quoted name also as a
 * whole (`"Full Name"` gives `Full Name`, `Full` and `Name`). A text in it is
 * no name. For a value that may be a name or an expression.
 */
export function namesInExpression(expression: string): string[] {
  const out: string[] = [];
  // Left to right, so a quote inside a quoted name starts no text, and the reverse
  for (const m of expression.matchAll(/'(?:[^']|'')*'|"((?:[^"]|"")*)"|`([^`]*)`|\[([^[\]'"]*)\]|[\p{L}_][\p{L}\p{N}_$]*/gu)) {
    const quoted = m[1]?.replace(/""/g, '"') ?? m[2] ?? m[3];
    if (quoted !== undefined) out.push(quoted, ...(quoted.match(WORD) ?? []));
    else if (!m[0].startsWith("'")) out.push(m[0]);
  }
  return out;
}

export interface DenyMatcher {
  /** Whether a pattern matches the name of a column, a field or a label. */
  name(name: string | null | undefined): boolean;
  /**
   * Whether a pattern matches a SQL expression as written, or a name in it.
   * The expression as a whole is never normalised: `customer.name` is a column
   * of a table, not a name with a dot.
   */
  expression(sql: string): boolean;
}

/** Compile deny patterns (case-insensitive); an invalid pattern is ignored. */
export function compileDenyPatterns(patterns: ReadonlyArray<string> | null | undefined): DenyMatcher {
  const compiled: RegExp[] = [];
  for (const p of patterns ?? []) {
    try {
      compiled.push(new RegExp(p, 'i'));
    } catch {
      // ignored: the settings schema already rejects invalid patterns
    }
  }
  const matches = (text: string) => compiled.some((re) => re.test(text));
  const name = (value: string | null | undefined) => !!value && (matches(value) || matches(normalizeName(value)));
  return { name, expression: (sql) => matches(sql) || namesInExpression(sql).some(name) };
}
