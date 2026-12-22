import {
  isRedacted,
  redacted,
  type BundleText,
  type DiagnosticBundle,
  type DiagnosticLlmCall,
  type RedactionReason,
} from './bundle.types';
import { emptyRedactionCounts } from './build-bundle';

/**
 * Redaction of a diagnostic bundle to level `shareable` (DIAG.2, #516): safe
 * to take out of the deployment. Pure; the input bundle is not changed.
 *
 * It works on stored text only. It never changes a prompt builder, the tracer
 * or anything the agent sends to a model.
 *
 * The rules, in the order of the bundle:
 * 1. SQL (steps, queries, probe repairs, metric expressions, fenced SQL in
 *    prompts, SQL fields of JSON replies and tool arguments): string literals
 *    become `'?'`, numbers `0`, comments are removed (`redactSqlLiterals`).
 * 2. Free text a person or a model wrote before any result existed (the
 *    question, the plan, the brief, clarification questions, planning prompts
 *    and replies): every sensitive value becomes `[value]` and every
 *    single-quoted literal `'?'`.
 * 3. Text written by code about a result (check messages, caveats, warnings):
 *    rule 2 plus every number becomes `0`.
 * 4. FAIL CLOSED: a text that embeds result rows or is written from them (the
 *    answer, the Explainer's, verifier's, reflection's and report's prompts
 *    and replies, finding statements), an engine or provider error text, SQL
 *    whose literals cannot be delimited, and any call the redaction does not
 *    know is replaced by `{ redacted: true, reason }`.
 * 5. Left out: the feedback comment, reasoning summaries, filter literals.
 *
 * `sensitiveValues: null` means the value list could not be loaded: no free
 * text can be cleaned, so every free text is replaced by a marker.
 */

export interface RedactBundleOptions {
  /**
   * Values to remove from free text: the value-index values of the
   * ontology's fields and anything else the caller knows. `null` when they
   * could not be loaded (every free text is then replaced by a marker).
   */
  sensitiveValues: readonly string[] | null;
}

// ─── SQL literals ───

export type SqlRedaction =
  | { ok: true; sql: string; literals: number; comments: number }
  | { ok: false; reason: 'unparseable' };

/** Dialects where a backslash escapes the next character inside a single-quoted string. */
const BACKSLASH_ESCAPE_DIALECTS = new Set(['mysql', 'databricks', 'snowflake']);
/** Dialects where a backslash is an ordinary character (outside `E''` strings). */
const NO_BACKSLASH_ESCAPE_DIALECTS = new Set(['postgresql', 'duckdb', 'sqlserver']);
/** Dialects where a double-quoted token is an identifier. Elsewhere (or unknown) it can be a string and is masked. */
const DOUBLE_QUOTE_IDENTIFIER_DIALECTS = new Set(['postgresql', 'snowflake', 'duckdb', 'sqlserver']);

const isIdentChar = (c: string | undefined): boolean => !!c && /[\p{L}\p{N}_$]/u.test(c);
const isDigit = (c: string | undefined): boolean => !!c && c >= '0' && c <= '9';

/**
 * Replaces the literals of a SQL text with typed placeholders: a string
 * becomes `'?'`, a number `0`. Comments are removed (they can carry text).
 * Identifiers stay: backtick-quoted ones always, double-quoted ones only for
 * a dialect where double quotes cannot be a string.
 *
 * A dedicated tokenizer, not a parser: agent SQL targets several dialects
 * and a statement that does not parse must still be redacted. It understands
 * single-quoted strings with `''`, `E''` strings, dollar-quoted strings,
 * quoted identifiers, `--` and nested block comments, and numbers.
 *
 * Fails (`ok: false`) rather than guess when a string, a dollar quote or a
 * quoted identifier is not closed, or when a backslash stands before a quote
 * inside a string and the dialect does not say whether it escapes it: a wrong
 * guess would put the rest of a literal outside the string.
 */
export function redactSqlLiterals(sql: string, dialect?: string | null): SqlRedaction {
  const d = (dialect ?? '').toLowerCase();
  const backslashEscapes = BACKSLASH_ESCAPE_DIALECTS.has(d);
  const backslashPlain = NO_BACKSLASH_ESCAPE_DIALECTS.has(d);
  const keepDoubleQuoted = DOUBLE_QUOTE_IDENTIFIER_DIALECTS.has(d);
  const fail: SqlRedaction = { ok: false, reason: 'unparseable' };

  let out = '';
  let literals = 0;
  let comments = 0;
  let i = 0;
  const n = sql.length;

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    // Line comment
    if (c === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') i++;
      comments++;
      continue;
    }
    // Block comment (nested, as PostgreSQL allows); not closed: the rest is comment
    if (c === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (sql[i] === '*' && sql[i + 1] === '/') {
          depth--;
          i += 2;
        } else i++;
      }
      comments++;
      out += ' ';
      continue;
    }
    // Single-quoted string
    if (c === "'") {
      // `E'...'`: the prefix letter was already written and is not part of a longer word
      const prefix = out[out.length - 1];
      const eString = (prefix === 'E' || prefix === 'e') && !isIdentChar(out[out.length - 2]);
      let j = i + 1;
      let closed = false;
      while (j < n) {
        const ch = sql[j];
        if (ch === '\\') {
          if (eString || backslashEscapes) {
            j += 2;
            continue;
          }
          // A backslash right before a quote: only a dialect without backslash escapes reads it for certain
          if (sql[j + 1] === "'" && !backslashPlain) return fail;
          j++;
          continue;
        }
        if (ch === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          closed = true;
          break;
        }
        j++;
      }
      if (!closed) return fail;
      out += "'?'";
      literals++;
      i = j + 1;
      continue;
    }
    // Dollar-quoted string: $$...$$ or $tag$...$tag$
    if (c === '$' && !isIdentChar(sql[i - 1])) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 80));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end < 0) return fail;
        out += "'?'";
        literals++;
        i = end + tag[0].length;
        continue;
      }
    }
    // Double-quoted: an identifier, or a string in MySQL and Databricks
    if (c === '"') {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (sql[j] === '\\' && !keepDoubleQuoted) {
          j += 2;
          continue;
        }
        if (sql[j] === '"') {
          if (sql[j + 1] === '"') {
            j += 2;
            continue;
          }
          closed = true;
          break;
        }
        j++;
      }
      if (!closed) return fail;
      if (keepDoubleQuoted) out += sql.slice(i, j + 1);
      else {
        out += '"?"';
        literals++;
      }
      i = j + 1;
      continue;
    }
    // Backtick identifier (MySQL, Databricks): kept
    if (c === '`') {
      const end = sql.indexOf('`', i + 1);
      if (end < 0) return fail;
      out += sql.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    // Bracket identifier (SQL Server): kept
    if (c === '[' && d === 'sqlserver') {
      const end = sql.indexOf(']', i + 1);
      if (end > 0 && !sql.slice(i, end).includes('\n')) {
        out += sql.slice(i, end + 1);
        i = end + 1;
        continue;
      }
    }
    // Number: not part of an identifier (`col1`, `finding_sq1`, `$1` stay)
    if ((isDigit(c) || (c === '.' && isDigit(next))) && !isIdentChar(sql[i - 1])) {
      let j = i;
      while (j < n && (isDigit(sql[j]) || sql[j] === '.')) j++;
      if ((sql[j] === 'e' || sql[j] === 'E') && (isDigit(sql[j + 1]) || ((sql[j + 1] === '+' || sql[j + 1] === '-') && isDigit(sql[j + 2])))) {
        j += 2;
        while (j < n && isDigit(sql[j])) j++;
      }
      // Hex and suffixed forms (0x1F, 10L): the letters belong to the literal
      while (j < n && isIdentChar(sql[j])) j++;
      out += '0';
      literals++;
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return { ok: true, sql: out.replace(/[ \t]+\n/g, '\n').trim(), literals, comments };
}

// ─── Sensitive values ───

const WORD = /[\p{L}\p{N}_]+/gu;
const VALUE_PLACEHOLDER = '[value]';
const QUOTES = new Set(["'", '"', '`', '\u2018', '\u2019', '\u201c', '\u201d']);
/** Longest value in words the matcher looks for; longer ones are matched on their first words. */
const MAX_VALUE_WORDS = 40;

/**
 * Finds the sensitive values in a text. A value matches case-insensitively,
 * on word boundaries (letters, digits and `_` are word characters, so the
 * value `active` does not match inside `is_active`), with any run of
 * whitespace equal to one space. A value of fewer than 3 characters is
 * replaced only when it stands between quotes.
 */
export class SensitiveValueMatcher {
  /** First word of a value to the most words a value starting with it has. */
  private readonly byFirstWord = new Map<string, number>();
  private readonly values = new Set<string>();
  private readonly shortValues = new Set<string>();
  /** Values with no letter or digit: they cannot be matched. */
  readonly unmatchable: number;

  constructor(values: readonly string[]) {
    let unmatchable = 0;
    for (const raw of values) {
      if (typeof raw !== 'string') continue;
      const words = raw.match(WORD);
      if (!words || words.length === 0) {
        if (raw.trim()) unmatchable++;
        continue;
      }
      // The value from its first to its last word character, lower-cased, whitespace collapsed
      const first = raw.search(/[\p{L}\p{N}_]/u);
      let last = raw.length;
      while (last > first && !/[\p{L}\p{N}_]/u.test(raw[last - 1])) last--;
      const core = raw.slice(first, last).toLowerCase().replace(/\s+/g, ' ');
      const kept = words.length > MAX_VALUE_WORDS ? MAX_VALUE_WORDS : words.length;
      const firstWord = words[0].toLowerCase();
      if (core.length < 3) {
        this.shortValues.add(core);
        continue;
      }
      this.values.add(words.length > MAX_VALUE_WORDS ? prefixOfWords(core, MAX_VALUE_WORDS) : core);
      this.byFirstWord.set(firstWord, Math.max(this.byFirstWord.get(firstWord) ?? 0, kept));
    }
    this.unmatchable = unmatchable;
  }

  get size(): number {
    return this.values.size + this.shortValues.size;
  }

  replace(text: string): { text: string; count: number } {
    if (this.size === 0 || !text) return { text, count: 0 };
    const tokens: Array<{ start: number; end: number; lower: string }> = [];
    for (const m of text.matchAll(WORD)) tokens.push({ start: m.index!, end: m.index! + m[0].length, lower: m[0].toLowerCase() });
    if (tokens.length === 0) return { text, count: 0 };

    let out = '';
    let cursor = 0;
    let count = 0;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      let matchedTo = -1;
      const max = this.byFirstWord.get(t.lower);
      if (max) {
        for (let len = Math.min(max, tokens.length - i); len >= 1; len--) {
          const candidate =
            len === 1 ? t.lower : text.slice(t.start, tokens[i + len - 1].end).toLowerCase().replace(/\s+/g, ' ');
          if (this.values.has(candidate)) {
            matchedTo = i + len - 1;
            break;
          }
        }
      }
      if (matchedTo < 0 && this.shortValues.has(t.lower) && QUOTES.has(text[t.start - 1]) && QUOTES.has(text[t.end])) {
        matchedTo = i;
      }
      if (matchedTo >= 0) {
        out += text.slice(cursor, t.start) + VALUE_PLACEHOLDER;
        cursor = tokens[matchedTo].end;
        count++;
        i = matchedTo;
      }
    }
    return count === 0 ? { text, count: 0 } : { text: out + text.slice(cursor), count };
  }
}

function prefixOfWords(core: string, words: number): string {
  let seen = 0;
  let end = core.length;
  for (const m of core.matchAll(WORD)) {
    seen++;
    if (seen === words) {
      end = m.index! + m[0].length;
      break;
    }
  }
  return core.slice(0, end);
}

// ─── The redaction run ───

/** Keys of a JSON reply or of tool arguments that hold SQL. */
const SQL_KEYS = new Set(['sql', 'fullSql', 'reconcileSql', 'standaloneSql', 'originalSql', 'repairedSql']);
/** The research scope stage's read-only concept tools: their arguments are concept names and a search text. */
const CONCEPT_TOOLS = new Set(['search_concepts', 'get_concept', 'concept_neighbourhood', 'concept_hierarchy']);
/** A code such as `llm_timeout` or `no_matching_data`: kept as is. */
const CODE_LIKE = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;
/** A text that carries an engine, provider or exception message. */
const ERROR_LIKE = /\berror\b|\bexception\b|\bdry run\b|\bsyntax\b|failed:/i;
/** A name an activity event may carry (same rule as `utils/activity.ts`). */
const NAME_PATTERN = /^[\p{L}\p{N}_.\- ]{1,100}$/u;

const NOTES = {
  sql: "SQL: string literals replaced by '?', numbers by 0, comments removed.",
  values: 'Free text: sensitive values (value index) replaced by [value]; single-quoted literals by \'?\'.',
  numbers: 'Check messages, caveats and warnings (written by code about a result): numbers replaced by 0.',
  answer: 'The answer text is removed: it states result values (contains_result_values).',
  rowCalls:
    'Model calls that read result rows (explainer, verifier, executor Python and empty-result repair, research reflect, report, combine, outside context) and calls of an unknown phase: prompts and responses removed (contains_result_values).',
  repairCalls:
    'Repair calls: the message with the engine error text is removed (error_text); the repaired statement is in steps and queries (see_steps_sql).',
  valueSection: 'Prompts: the "Column Values (from the value index)" section is removed whole.',
  conversation:
    'Prompts: under "Previous Conversation" only the previous data turns are kept (SQL literals replaced); recent messages are removed because an earlier answer states result values.',
  revision: 'Prompts: the verifier diagnosis under "REVISION REQUIRED" is removed.',
  errors: 'Engine, provider and exception texts are removed unless they are a code (error_text).',
  unparseable: 'A SQL text or prompt block whose literals could not be delimited is removed whole (unparseable).',
  findings: 'Deep research: finding statements, reflection reasons, dropped and unanswered texts and the outside context are removed (written from result rows).',
  omitted: 'Left out at this level: feedback comments, reasoning summaries, filter literals of the evidence.',
  toolArgs: 'Tool arguments: SQL redacted as above; Python and arguments of unknown tools removed.',
  unavailable:
    'The sensitive values could not be loaded: every free text is removed (sensitive_values_unavailable). SQL is still shown with its literals replaced.',
  noValues: 'No sensitive value was supplied (the value index is empty or off): nothing to replace in free text.',
  unmatchable: 'Some sensitive values have no letter or digit and cannot be matched in text.',
  schemaText:
    'Schema text in prompts (dataset YAML, descriptions, business terms) is kept; a value written inside a description is removed only when it is a sensitive value or a quoted literal.',
} as const;

class Redactor {
  readonly counts = emptyRedactionCounts();
  private readonly notes = new Set<string>();
  private readonly matcher: SensitiveValueMatcher | null;

  constructor(
    sensitiveValues: readonly string[] | null,
    /** Dialect of the run's warehouse; null when no executed query recorded one. */
    private readonly dialect: string | null,
  ) {
    this.matcher = sensitiveValues ? new SensitiveValueMatcher(sensitiveValues) : null;
    if (!this.matcher) this.note('unavailable');
    else if (this.matcher.size === 0) this.note('noValues');
    if (this.matcher && this.matcher.unmatchable > 0) this.note('unmatchable');
  }

  note(key: keyof typeof NOTES): void {
    this.notes.add(NOTES[key]);
  }

  noteList(): string[] {
    return [...this.notes];
  }

  mark(reason: RedactionReason): BundleText {
    this.counts.redactedTexts++;
    if (reason === 'unparseable') this.note('unparseable');
    if (reason === 'error_text') this.note('errors');
    return redacted(reason);
  }

  omit(value: BundleText | null): BundleText | null {
    if (value === null) return null;
    this.counts.omitted++;
    this.note('omitted');
    return redacted('omitted');
  }

  /** A text that is always removed for `reason`. */
  drop(value: BundleText | null, reason: RedactionReason): BundleText | null {
    if (value === null) return null;
    if (isRedacted(value)) return value;
    return this.mark(reason);
  }

  // ── SQL ──

  private sqlString(sql: string, dialect?: string | null): string | null {
    const result = redactSqlLiterals(sql, dialect ?? this.dialect);
    if (!result.ok) return null;
    this.counts.sqlStatements++;
    this.counts.sqlLiterals += result.literals;
    this.counts.sqlComments += result.comments;
    this.note('sql');
    return result.sql;
  }

  sql(value: BundleText | null, dialect?: string | null): BundleText | null {
    if (value === null || isRedacted(value)) return value;
    return this.sqlString(value, dialect) ?? this.mark('unparseable');
  }

  // ── Free text ──

  private replaceValues(text: string): string {
    const result = this.matcher!.replace(text);
    this.counts.values += result.count;
    return result.text;
  }

  /** `'literal'` in prose: a quote not inside a word, at most 200 characters, one line. */
  private maskQuoted(text: string): string {
    return text.replace(/(?<![\p{L}\p{N}])'([^'\n]{1,200})'(?![\p{L}\p{N}])/gu, (match, inner: string) => {
      if (inner === '?') return match;
      this.counts.quotedLiterals++;
      return "'?'";
    });
  }

  private maskNumbers(text: string): string {
    return text.replace(/(\bsteps?\s+)?(?<![\p{L}\p{N}_])\d+(?:[.,]\d+)*(?![\p{L}_])/giu, (match, step?: string) => {
      if (step) return match;
      this.counts.numbers++;
      return '0';
    });
  }

  private freeString(text: string, options: { quoted?: boolean; numbers?: boolean } = {}): string {
    let out = this.replaceValues(text);
    if (options.quoted !== false) out = this.maskQuoted(out);
    if (options.numbers) out = this.maskNumbers(out);
    this.counts.texts++;
    this.note('values');
    return out;
  }

  /** The question: sensitive values only (the wording is what an analyst needs). */
  question(value: BundleText | null): BundleText | null {
    if (value === null || isRedacted(value)) return value;
    if (!this.matcher) return this.mark('sensitive_values_unavailable');
    return this.freeString(value, { quoted: false });
  }

  /** Text a person or a model wrote before any result existed. */
  free(value: BundleText | null): BundleText | null {
    if (value === null || isRedacted(value)) return value;
    if (!this.matcher) return this.mark('sensitive_values_unavailable');
    return this.freeString(value);
  }

  /** Text code wrote about a result: numbers are result values. */
  derived(value: BundleText | null): BundleText | null {
    if (value === null || isRedacted(value)) return value;
    if (!this.matcher) return this.mark('sensitive_values_unavailable');
    this.note('numbers');
    return this.freeString(value, { numbers: true });
  }

  /** As `derived`, for a text that can quote an engine error: such a text is removed. */
  derivedOrError(value: BundleText | null): BundleText | null {
    if (value === null || isRedacted(value)) return value;
    if (CODE_LIKE.test(value)) return value;
    if (ERROR_LIKE.test(value)) return this.mark('error_text');
    return this.derived(value);
  }

  /** An engine, provider or exception text: kept only when it is a code. */
  error(value: BundleText | null): BundleText | null {
    if (value === null || isRedacted(value)) return value;
    return CODE_LIKE.test(value) ? value : this.mark('error_text');
  }

  /** A reason that is a code, else free text. */
  codeOrFree(value: BundleText | null): BundleText | null {
    if (value === null || isRedacted(value)) return value;
    return CODE_LIKE.test(value) ? value : this.free(value);
  }

  // ── JSON (structured replies, tool arguments) ──

  private jsonValue(value: unknown, key: string | null): unknown {
    if (typeof value === 'string') {
      if (key !== null && SQL_KEYS.has(key)) {
        const sql = this.sqlString(value);
        if (sql !== null) return sql;
        this.counts.redactedTexts++;
        this.note('unparseable');
        return '[redacted: unparseable]';
      }
      return this.freeString(value);
    }
    if (Array.isArray(value)) return value.map((v) => this.jsonValue(v, key));
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) out[k] = this.jsonValue(v, k);
      return out;
    }
    return value;
  }

  /** A JSON text: SQL fields redacted as SQL, every other string as free text. Null when it is not JSON. */
  private jsonText(text: string): string | null {
    const trimmed = text.trim();
    if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
    return JSON.stringify(this.jsonValue(parsed, null));
  }

  /** Arguments of a tool call (JSON text). */
  toolArgs(name: string, args: BundleText): BundleText {
    if (isRedacted(args)) return args;
    this.note('toolArgs');
    if (name === 'run_python') return this.mark('model_written_code');
    if (name !== 'query_database' && !CONCEPT_TOOLS.has(name)) return this.mark('unknown_tool_arguments');
    if (!this.matcher) return this.mark('sensitive_values_unavailable');
    return this.jsonText(args) ?? this.mark('unparseable');
  }

  // ── Prompts ──

  /**
   * A message of a planning call (router, planner, SQL builder, research
   * scope): schema text, the question and the plan, no result rows. Known
   * blocks that do carry values are cut out first; a block whose end cannot
   * be found removes the whole message.
   */
  promptText(text: string, role: string): BundleText {
    if (!this.matcher) return this.mark('sensitive_values_unavailable');
    let out = text;

    // 1. The value index section: values listed as JSON strings, one line each, up to the next heading
    const valuesAt = out.indexOf('\n## Column Values (from the value index)\n');
    if (valuesAt >= 0) {
      const from = valuesAt + 1;
      const next = out.indexOf('\n## ', from);
      out = `${out.slice(0, from)}## Column Values (from the value index)\n[redacted: value index section]\n${next >= 0 ? out.slice(next) : ''}`;
      this.counts.promptBlocks++;
      this.note('valueSection');
    }

    // 2. The verifier diagnosis of a revision (SQL builder): written from result rows. The template's own
    //    "## Rules" heading follows it and is the last one in the prompt.
    const revisionAt = out.indexOf('\n## REVISION REQUIRED\n');
    if (revisionAt >= 0) {
      const rules = out.lastIndexOf('\n## Rules\n');
      if (rules <= revisionAt) return this.mark('unparseable');
      out = `${out.slice(0, revisionAt)}\n## REVISION REQUIRED\n[redacted: verifier diagnosis]\n${out.slice(rules)}`;
      this.counts.promptBlocks++;
      this.note('revision');
    }

    // 3. Research scope: "Conversation so far" holds earlier message text; the template's next heading ends it
    const soFarAt = out.indexOf('\n## Conversation so far\n');
    if (soFarAt >= 0) {
      const end = Math.max(out.lastIndexOf('\n## How to explore\n'), out.lastIndexOf('\n## The brief\n'));
      if (end <= soFarAt) return this.mark('unparseable');
      out = `${out.slice(0, soFarAt)}\n## Conversation so far\n[redacted: previous messages]\n${out.slice(end)}`;
      this.counts.promptBlocks++;
      this.note('conversation');
    }

    // 4. "Previous Conversation" is the last section of the router and planner prompts. Its first part, the
    //    previous data turns, holds questions, names and fenced SQL and is kept; "Recent messages" holds earlier
    //    answers and is removed, with everything after it.
    const header = '\n## Previous Conversation\n';
    const conversationAt = out.indexOf(header);
    if (conversationAt >= 0) {
      const tail = out.slice(conversationAt + header.length);
      let kept: string;
      if (tail.trim() === 'This is the start of the conversation.') kept = tail;
      else if (tail.startsWith('### Previous data turns')) {
        const recent = tail.indexOf('\n\n### Recent messages');
        kept = recent >= 0 ? `${tail.slice(0, recent)}\n\n### Recent messages\n\n[redacted: previous messages]` : tail;
        if (recent >= 0) this.counts.promptBlocks++;
      } else {
        kept = '[redacted: previous messages]';
        this.counts.promptBlocks++;
      }
      out = out.slice(0, conversationAt + header.length) + kept;
      this.note('conversation');
    }

    // 5. Fenced SQL (verified examples, the previous turn's SQL, the dependencies of a research step)
    const openers = (out.match(/```sql/gi) ?? []).length;
    let fences = 0;
    let failed = false;
    out = out.replace(/```sql([^\n]*)\n([\s\S]*?)```/gi, (_match, info: string, body: string) => {
      fences++;
      const sql = this.sqlString(body);
      if (sql === null) {
        failed = true;
        return '```sql\n```';
      }
      return `\`\`\`sql${info}\n${sql}\n\`\`\``;
    });
    if (failed || fences !== openers) return this.mark('unparseable');

    // 6. A model's reply that holds SQL outside a fence cannot be delimited
    if ((role === 'ai' || role === 'assistant') && /\bselect\b[\s\S]*\bfrom\b/i.test(out.replace(/```[\s\S]*?```/g, ''))) {
      return this.mark('unparseable');
    }

    this.note('schemaText');
    return this.freeString(out);
  }

  /** A model's reply of a planning call: JSON (structured output) or text. */
  replyText(text: string): BundleText {
    if (!this.matcher) return this.mark('sensitive_values_unavailable');
    // The validate repair replays the router's reply as "route: simple\nquery: {...}"
    const replay = /^(route: simple\nquery: )(\{[\s\S]*\})\s*$/.exec(text);
    if (replay) {
      const json = this.jsonText(replay[2]);
      return json === null ? this.mark('unparseable') : replay[1] + json;
    }
    return this.jsonText(text) ?? this.promptText(text, 'ai');
  }
}

/** How the redaction treats one model call, from its phase and purpose. */
type CallPolicy = 'planning' | 'validate_repair' | 'executor_repair' | 'rows';

function policyOf(call: DiagnosticLlmCall): CallPolicy {
  const purpose = call.purpose ?? '';
  switch (call.phase) {
    case 'router':
    case 'planner':
    case 'sql_builder':
    case 'research_scope':
      return 'planning';
    case 'validate':
      return purpose.startsWith('simple_query_repair') ? 'validate_repair' : 'rows';
    case 'executor':
      return purpose.startsWith('sql_repair_step') ? 'executor_repair' : 'rows';
    default:
      // explainer, verifier, research_reflect, research_report, research_combine,
      // research_outside_context, control and any phase added later
      return 'rows';
  }
}

function redactCall(r: Redactor, call: DiagnosticLlmCall): DiagnosticLlmCall {
  const policy = policyOf(call);
  let promptMessages: DiagnosticLlmCall['promptMessages'];
  let responseContent: BundleText;

  if (policy === 'rows') {
    r.note('rowCalls');
    promptMessages = call.promptMessages.map((m) => ({ role: m.role, content: r.mark('contains_result_values') }));
    responseContent = r.mark('contains_result_values');
  } else if (policy === 'executor_repair') {
    // system: the fixed instruction; human: the failed SQL with the engine's error text; reply: the repaired SQL
    r.note('repairCalls');
    promptMessages = call.promptMessages.map((m) => ({
      role: m.role,
      content: isRedacted(m.content)
        ? m.content
        : m.role === 'system'
          ? r.promptText(m.content, m.role)
          : r.mark('error_text'),
    }));
    responseContent = r.mark('see_steps_sql');
  } else {
    // planning and the simple tier's repair. In the repair, the human message after the replayed reply lists
    // the failed checks, which can quote the dry run's error text.
    let afterReply = false;
    promptMessages = call.promptMessages.map((m) => {
      if (isRedacted(m.content)) return m;
      const isReply = m.role === 'ai' || m.role === 'assistant';
      let content: BundleText;
      if (policy === 'validate_repair' && afterReply && !isReply) {
        r.note('repairCalls');
        content = r.mark('error_text');
      } else if (isReply) content = r.replyText(m.content);
      else if (m.role === 'human' || m.role === 'user') content = r.promptText(m.content, m.role);
      else content = r.promptText(m.content, m.role);
      if (isReply) afterReply = true;
      return { role: m.role, content };
    });
    responseContent = isRedacted(call.responseContent) ? call.responseContent : r.replyText(call.responseContent);
  }

  return {
    ...call,
    promptMessages,
    responseContent,
    toolCalls: call.toolCalls.map((t) => ({ name: t.name, args: policy === 'rows' ? r.mark('contains_result_values') : r.toolArgs(t.name, t.args) })),
    tokens: { ...call.tokens },
    error: r.error(call.error),
    reasoningSummary: r.omit(call.reasoningSummary),
  };
}

/** Names, numbers and switches of an activity detail; any other string is dropped. */
function safeDetail(value: unknown, depth = 0): unknown {
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return NAME_PATTERN.test(value) ? value : undefined;
  if (depth > 4) return undefined;
  if (Array.isArray(value)) return value.map((v) => safeDetail(v, depth + 1)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const safe = safeDetail(v, depth + 1);
      if (safe !== undefined) out[k] = safe;
    }
    return out;
  }
  return undefined;
}

/**
 * The `shareable` copy of a bundle. See the rules at the top of this file;
 * `redaction.counts` and `redaction.notes` of the result say what was done.
 */
export function redactBundle(input: DiagnosticBundle, options: RedactBundleOptions): DiagnosticBundle {
  // A deep copy: nothing of the result shares an object with the input
  const bundle: DiagnosticBundle = structuredClone(input);
  const dialect =
    bundle.queries.find((q) => q.engine === 'warehouse' && q.dialect)?.dialect ??
    bundle.queries.find((q) => q.dialect && q.dialect !== 'duckdb')?.dialect ??
    null;
  const r = new Redactor(options.sensitiveValues, dialect);

  const free = (v: BundleText | null) => r.free(v);
  const freeText = (v: BundleText) => r.free(v) as BundleText;
  const derivedText = (v: BundleText) => r.derived(v) as BundleText;
  const derivedOrErrorText = (v: BundleText) => r.derivedOrError(v) as BundleText;
  const check = <T extends { detail: BundleText | null }>(c: T): T => ({ ...c, detail: r.derived(c.detail) });

  const o = bundle.outcome;
  // Sub-questions a reflection added were written by a call that read result rows
  const addedByReflection = new Set((bundle.research?.reflections ?? []).flatMap((x) => x.added));

  // The answer states result values. Only a clarification (questions, no result) is kept.
  let answerText: BundleText | null;
  if (bundle.answer.text === null) answerText = null;
  else if (o.outcome === 'clarification') answerText = r.free(bundle.answer.text);
  else if (o.outcome === 'error') answerText = r.drop(bundle.answer.text, 'error_text');
  else {
    r.note('answer');
    answerText = r.drop(bundle.answer.text, 'contains_result_values');
  }

  const result: DiagnosticBundle = {
    header: { ...bundle.header, level: 'shareable', ids: { ...bundle.header.ids } },
    question: { ...bundle.question, text: r.question(bundle.question.text) },
    outcome: {
      ...o,
      escalationReason: r.derivedOrError(o.escalationReason),
      routingViolations: o.routingViolations.map(derivedOrErrorText),
      tokens: { ...o.tokens },
      cost: { ...o.cost, unpricedModels: [...o.cost.unpricedModels] },
      error: r.error(o.error),
      cannotAnswer: o.cannotAnswer
        ? {
            ...o.cannotAnswer,
            reason: r.codeOrFree(o.cannotAnswer.reason) as BundleText,
            // "Extra detail for coded reasons (e.g. the underlying error)"
            detail: r.error(o.cannotAnswer.detail),
            missingConcepts: o.cannotAnswer.missingConcepts.map(freeText),
          }
        : null,
      clarificationQuestions: o.clarificationQuestions.map((q) => ({
        question: freeText(q.question),
        assumption: free(q.assumption),
        options: q.options.map((x) => ({ label: freeText(x.label), interpretation: freeText(x.interpretation) })),
      })),
    },
    timeline: {
      startedAt: bundle.timeline.startedAt,
      phases: bundle.timeline.phases.map((p) => ({ ...p })),
      events: bundle.timeline.events.map((e) => {
        // `llm_thinking.text` is a reasoning summary: left out
        if (e.kind === 'llm_thinking') {
          const { text: _text, ...rest } = e.detail as Record<string, unknown>;
          if (_text !== undefined) r.omit('');
          return { ...e, detail: (safeDetail(rest) ?? {}) as Record<string, unknown> };
        }
        return { ...e, detail: (safeDetail(e.detail) ?? {}) as Record<string, unknown> };
      }),
    },
    plan: bundle.plan
      ? {
          ...bundle.plan,
          intent: free(bundle.plan.intent),
          metrics: bundle.plan.metrics.map(freeText),
          dimensions: bundle.plan.dimensions.map(freeText),
          timeWindow: free(bundle.plan.timeWindow),
          filters: bundle.plan.filters.map(freeText),
          grain: free(bundle.plan.grain),
          ambiguities: bundle.plan.ambiguities.map((a) => ({ question: freeText(a.question), assumption: free(a.assumption) })),
          acceptanceChecks: bundle.plan.acceptanceChecks.map(freeText),
          requiredConcepts: bundle.plan.requiredConcepts.map((c) => ({ ...c, phrase: freeText(c.phrase) })),
        }
      : null,
    grounding: {
      discovery: bundle.grounding.discovery
        ? { ...bundle.grounding.discovery, warnings: bundle.grounding.discovery.warnings.map(derivedText) }
        : null,
      joinPlan: bundle.grounding.joinPlan
        ? {
            ...bundle.grounding.joinPlan,
            notes: r.derived(bundle.grounding.joinPlan.notes),
            warnings: bundle.grounding.joinPlan.warnings.map(derivedText),
            steps: bundle.grounding.joinPlan.steps.map((s) => ({
              ...s,
              joinCheckReason: r.derivedOrError(s.joinCheckReason),
              fanOut: s.fanOut ? { ...s.fanOut, reasons: s.fanOut.reasons.map(derivedText) } : null,
              warnings: s.warnings.map(derivedText),
            })),
          }
        : null,
      verifiedExamples: bundle.grounding.verifiedExamples.map((e) => ({ ...e })),
      verifiedQueryUsed: bundle.grounding.verifiedQueryUsed
        ? { ...bundle.grounding.verifiedQueryUsed, question: free(bundle.grounding.verifiedQueryUsed.question) }
        : null,
    },
    steps: bundle.steps.map((s) => ({
      ...s,
      description: free(s.description),
      sql: {
        executed: r.sql(s.sql.executed),
        original: r.sql(s.sql.original),
        repaired: r.sql(s.sql.repaired),
        reconcile: r.sql(s.sql.reconcile),
      },
      error: r.error(s.error),
      chartCaveats: s.chartCaveats.map(derivedText),
      reconcile: s.reconcile ? { ...s.reconcile, error: r.error(s.reconcile.error) } : null,
      emptyResultProbe: s.emptyResultProbe
        ? {
            ...s.emptyResultProbe,
            reason: r.derivedOrError(s.emptyResultProbe.reason),
            originalSql: r.sql(s.emptyResultProbe.originalSql),
            repairedSql: r.sql(s.emptyResultProbe.repairedSql),
          }
        : null,
    })),
    queries: bundle.queries.map((q) => ({
      ...q,
      sql: r.sql(q.sql, q.dialect),
      // A standalone statement runs on the warehouse, whatever engine ran the combine
      standaloneSql: r.sql(q.standaloneSql, q.engine === 'duckdb' ? dialect : q.dialect),
      error: r.error(q.error),
    })),
    checks: {
      verification: bundle.checks.verification
        ? {
            ...bundle.checks.verification,
            // A code check's message is a fixed sentence with counts; an LLM-written check prints what it read
            checks: bundle.checks.verification.checks.map((c) => ({
              ...c,
              message: c.source === 'code' ? r.derived(c.message) : r.drop(c.message, 'contains_result_values'),
            })),
          }
        : null,
      guards: {
        ...bundle.checks.guards,
        conceptCoverage: bundle.checks.guards.conceptCoverage
          ? { ...bundle.checks.guards.conceptCoverage, missing: bundle.checks.guards.conceptCoverage.missing.map(freeText) }
          : null,
        requirements: bundle.checks.guards.requirements
          ? {
              ...bundle.checks.guards.requirements,
              checked: bundle.checks.guards.requirements.checked.map((c) => ({ ...c, phrase: free(c.phrase), value: free(c.value) })),
            }
          : null,
        metricConformance: bundle.checks.guards.metricConformance
          ? { ...bundle.checks.guards.metricConformance, reason: r.derivedOrError(bundle.checks.guards.metricConformance.reason) }
          : null,
        fanOut: bundle.checks.guards.fanOut.map((f) => ({ ...f, reasons: f.reasons.map(derivedText) })),
      },
      evidence: bundle.checks.evidence
        ? {
            ...bundle.checks.evidence,
            joins: bundle.checks.evidence.joins.map((j) => ({ ...j, on: free(j.on) })),
            metrics: bundle.checks.evidence.metrics.map((m) => ({ ...m, expression: r.sql(m.expression) })),
            filters: bundle.checks.evidence.filters.map((f) => ({ ...f, value: r.omit(f.value) })),
            timeWindow: free(bundle.checks.evidence.timeWindow),
            grain: free(bundle.checks.evidence.grain),
            checks: bundle.checks.evidence.checks.map(check),
            caveats: bundle.checks.evidence.caveats.map(derivedOrErrorText),
          }
        : null,
      dataLineage: bundle.checks.dataLineage
        ? {
            ...bundle.checks.dataLineage,
            joins: bundle.checks.dataLineage.joins.map((j) => ({ ...j, on: free(j.on) })),
            timeWindow: free(bundle.checks.dataLineage.timeWindow),
            filters: bundle.checks.dataLineage.filters.map(freeText),
            grain: free(bundle.checks.dataLineage.grain),
          }
        : null,
      // A caveat is a sentence built in code; one that quotes a step or Explainer error is removed
      caveats: bundle.checks.caveats.map(derivedOrErrorText),
    },
    research: bundle.research ? redactResearch(r, bundle.research, addedByReflection) : null,
    toolCalls: bundle.toolCalls.map((t) => ({ ...t, args: r.toolArgs(t.name, t.args) })),
    llmCalls: Array.isArray(bundle.llmCalls) ? bundle.llmCalls.map((c) => redactCall(r, c)) : { purged: true },
    feedback: bundle.feedback.map((f) => ({ ...f, comment: r.omit(f.comment) })),
    signals: bundle.signals.map((s) => ({ ...s })),
    answer: { text: answerText, chars: bundle.answer.chars },
    redaction: { level: 'shareable', counts: r.counts, notes: [] },
  };
  result.redaction.notes = r.noteList();
  return result;
}

function redactResearch(
  r: Redactor,
  research: NonNullable<DiagnosticBundle['research']>,
  addedByReflection: ReadonlySet<string>,
): NonNullable<DiagnosticBundle['research']> {
  const freeText = (v: BundleText) => r.free(v) as BundleText;
  const check = <T extends { detail: BundleText | null }>(c: T): T => ({ ...c, detail: r.derived(c.detail) });
  r.note('findings');
  return {
    ...research,
    // The scope stage reads concepts, never data: its brief is free text
    brief: research.brief
      ? {
          ...research.brief,
          interpretation: r.free(research.brief.interpretation),
          population: r.free(research.brief.population),
          timeScope: r.free(research.brief.timeScope),
          assumptions: research.brief.assumptions.map(freeText),
          alternatives: research.brief.alternatives.map((a) => ({ label: freeText(a.label), interpretation: freeText(a.interpretation) })),
        }
      : null,
    subQuestions: research.subQuestions.map((s) => {
      const fromRows = addedByReflection.has(s.id);
      return {
        ...s,
        text: fromRows ? r.drop(s.text, 'contains_result_values') : r.free(s.text),
        purpose: fromRows ? r.drop(s.purpose, 'contains_result_values') : r.free(s.purpose),
        located: s.located
          ? {
              ...s.located,
              warnings: s.located.warnings.map((w) => r.derived(w) as BundleText),
              notAnswerable: s.located.notAnswerable
                ? { ...s.located.notAnswerable, detail: r.derivedOrError(s.located.notAnswerable.detail) }
                : null,
            }
          : null,
        finding: s.finding
          ? {
              ...s.finding,
              reason: r.derivedOrError(s.finding.reason),
              // Its figures are value slots filled from the result
              statement: r.drop(s.finding.statement, 'contains_result_values'),
              checks: s.finding.checks.map(check),
            }
          : null,
        corroboration: s.corroboration
          ? {
              ...s.corroboration,
              totalCheck: s.corroboration.totalCheck ? check(s.corroboration.totalCheck) : null,
              secondRoute: s.corroboration.secondRoute ? check(s.corroboration.secondRoute) : null,
            }
          : null,
        dropped: s.dropped ? { reason: r.drop(s.dropped.reason, 'contains_result_values') } : null,
      };
    }),
    // A reflection reads the result rows of the batch that just ended
    reflections: research.reflections.map((x) => ({ ...x, reason: r.drop(x.reason, 'contains_result_values') })),
    limits: { ...research.limits },
    budget: { ...research.budget },
    report: research.report
      ? {
          ...research.report,
          unanswered: research.report.unanswered.map((u) => ({
            what: r.drop(u.what, 'contains_result_values') as BundleText,
            reason: u.reason !== null && !isRedacted(u.reason) && CODE_LIKE.test(u.reason) ? u.reason : r.drop(u.reason, 'contains_result_values'),
          })),
          assumptions: research.report.assumptions.map(freeText),
          outsideContext: r.drop(research.report.outsideContext, 'contains_result_values'),
        }
      : null,
  };
}
