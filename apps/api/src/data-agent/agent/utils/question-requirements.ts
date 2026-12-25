/**
 * Requirements check (DA3.3, issue #170).
 *
 * The Router and the Planner extract what the question explicitly states
 * about its result (a year, a top-N, an order, a ratio, "every", a filter
 * value) inside their existing structured output. This module:
 *
 *  1. Grounds the extracted requirements against the question: one is kept
 *     only when its phrase is in the question and its value can be derived
 *     from its phrase, so the model cannot invent one (`groundRequirements`).
 *  2. Checks each kept requirement against the SQL, deterministically and
 *     leniently (`checkRequirements`). Comments are ignored and string
 *     literals are matched apart from the code. A requirement the check
 *     cannot evaluate is `inconclusive`, never `met`. For a multi-step plan a
 *     requirement is met when any step's SQL meets it.
 *
 * Pure: no LLM call, no I/O, no logging (phrases and values are question text).
 *
 * Idea ported from NVIDIA Auto Ontology (Apache-2.0, NVIDIA/auto-ontology
 * commit 6fd52f0, `auto_ontology/retrieval/text_to_sql/react/requirements.py`):
 * keep a requirement only when its phrase is in the question and its value in
 * its phrase, and hold the final SQL back once when it does not show them.
 * Reimplemented here with Knecta's kinds and checks; no code copied.
 */
import { z } from 'zod';
import { neutraliseStepRefs } from '../sql/step-values';
import type { ContextPack } from '../../../ontologies/grounding/grounding.types';
import type {
  QuestionRequirement,
  RequirementCheck,
  RequirementKind,
  RequirementOutcome,
  RequirementsReport,
} from '../types';

export const REQUIREMENT_KINDS = [
  'filter_value',
  'year',
  'date_range',
  'relative_window',
  'top_n',
  'order',
  'distinct',
  'ratio',
  'scale',
  'quantifier',
  'output',
] as const;

const KIND_SET: ReadonlySet<string> = new Set(REQUIREMENT_KINDS);

/** Kinds recorded but not checked against the SQL. */
export const NOT_CHECKED_KINDS: ReadonlySet<RequirementKind> = new Set(['scale', 'output']);

/** Requirements kept at most per question. */
export const MAX_REQUIREMENTS = 20;

/** Longest phrase accepted (characters). */
const MAX_PHRASE_LENGTH = 200;

/** Structured output of one requirement (Router and Planner, when the guard is on). */
export const QuestionRequirementSchema = z.object({
  kind: z
    .enum(REQUIREMENT_KINDS)
    .describe(
      'year | date_range | relative_window | top_n | order | distinct | ratio | scale | quantifier | filter_value | output',
    ),
  phrase: z.string().describe('The exact words of the question that state the requirement, copied from the question'),
  value: z
    .string()
    .nullable()
    .describe('The stated value: "2024", "5", "desc", "percent", "every", a filter literal; null when there is none'),
});

export const QuestionRequirementsSchema = z
  .array(QuestionRequirementSchema)
  .describe('What the question explicitly states about the result. Only what it states; never inferred. Empty when none.');

// ─── Grounding ───

/** Number words accepted for a count (one to twenty). */
export const NUMBER_WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
};

/** Lower case, straight quotes, single spaces. */
export function normalizeForMatch(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whole-number tokens of a text (digits only). */
function digitTokens(text: string): string[] {
  return text.match(/\d+/g) ?? [];
}

/** Numbers a phrase states, as digits or as a number word (one to twenty). */
function numbersInPhrase(phrase: string): number[] {
  const out = digitTokens(phrase).map((d) => Number(d));
  for (const word of phrase.match(/[a-z]+/g) ?? []) {
    if (NUMBER_WORDS[word] !== undefined) out.push(NUMBER_WORDS[word]);
  }
  return out;
}

/** True when the phrase states the number, in digits or as a number word. */
export function numberInPhrase(n: number, phrase: string): boolean {
  return numbersInPhrase(normalizeForMatch(phrase)).includes(n);
}

const YEAR = /\b(1[89]\d\d|2\d\d\d)\b/g;
const yearsIn = (text: string): string[] => [...new Set(text.match(YEAR) ?? [])];

const DESC_WORDS = /\b(desc|descending|highest|largest|biggest|most|greatest|top|best|latest|newest|recent|decreasing)\b/;
const ASC_WORDS = /\b(asc|ascending|lowest|smallest|least|fewest|worst|earliest|oldest|increasing|alphabetical)\b/;

export interface GroundedRequirements {
  /** Requirements kept: phrase in the question, value derivable from the phrase. */
  requirements: QuestionRequirement[];
  /** Requirements the model returned. */
  extracted: number;
  /** Requirements dropped as not grounded in the question, malformed or duplicate. */
  dropped: number;
}

/** One requirement grounded against the normalized question; null when dropped. */
function groundOne(raw: unknown, question: string): QuestionRequirement | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.kind !== 'string' || !KIND_SET.has(r.kind)) return null;
  if (typeof r.phrase !== 'string') return null;
  const kind = r.kind as RequirementKind;
  const phraseRaw = r.phrase.trim();
  const phrase = normalizeForMatch(phraseRaw);
  if (!phrase || phrase.length > MAX_PHRASE_LENGTH || !question.includes(phrase)) return null;
  const valueRaw = typeof r.value === 'string' && r.value.trim() ? r.value.trim() : null;
  const value = valueRaw ? normalizeForMatch(valueRaw) : null;

  // Every number of the value must be stated in the phrase (digits or a number word).
  const numbersDerivable = (v: string): boolean => digitTokens(v).every((d) => numberInPhrase(Number(d), phrase));

  switch (kind) {
    case 'year': {
      const years = value ? yearsIn(value) : yearsIn(phrase);
      if (years.length === 0 || !years.every((y) => yearsIn(phrase).includes(y))) return null;
      return { kind, phrase: phraseRaw, value: years.join(',') };
    }
    case 'top_n': {
      let n: number | null = null;
      if (value) {
        const d = digitTokens(value)[0];
        n = d !== undefined ? Number(d) : NUMBER_WORDS[value] ?? null;
      } else {
        n = numbersInPhrase(phrase)[0] ?? null;
      }
      if (n === null || !Number.isFinite(n) || n <= 0 || !numberInPhrase(n, phrase)) return null;
      return { kind, phrase: phraseRaw, value: String(n) };
    }
    case 'date_range': {
      // Month and day digits of a normalized date need not be in the phrase ("Q1 2024"); its years must.
      if (value && !yearsIn(value).every((y) => yearsIn(phrase).includes(y))) return null;
      return { kind, phrase: phraseRaw, value: valueRaw };
    }
    case 'order': {
      const source = value ?? phrase;
      const direction = DESC_WORDS.test(source) ? 'desc' : ASC_WORDS.test(source) ? 'asc' : null;
      return { kind, phrase: phraseRaw, value: direction };
    }
    case 'filter_value': {
      // The literal must be words of the phrase
      if (value && !phrase.includes(value)) return null;
      return { kind, phrase: phraseRaw, value: valueRaw };
    }
    default: {
      if (value && !numbersDerivable(value)) return null;
      return { kind, phrase: phraseRaw, value: valueRaw };
    }
  }
}

/**
 * Keep a requirement only when its phrase is a substring of the question (case
 * and whitespace insensitive) and its value can be derived from the phrase;
 * count the rest as dropped. A missing or malformed list extracts nothing.
 */
export function groundRequirements(raw: unknown, question: string): GroundedRequirements {
  if (!Array.isArray(raw)) return { requirements: [], extracted: 0, dropped: 0 };
  const q = normalizeForMatch(question ?? '');
  const requirements: QuestionRequirement[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const kept = groundOne(item, q);
    if (!kept) continue;
    const key = `${kept.kind}|${normalizeForMatch(kept.phrase)}|${kept.value ?? ''}`;
    if (seen.has(key) || requirements.length >= MAX_REQUIREMENTS) continue;
    seen.add(key);
    requirements.push(kept);
  }
  return { requirements, extracted: raw.length, dropped: raw.length - requirements.length };
}

const NUMBER = `(?:\\d{1,4}|${Object.keys(NUMBER_WORDS).join('|')})`;
const TOP_N = new RegExp(`\\b(?:top|bottom)\\s+${NUMBER}\\b|\\b${NUMBER}\\s+(?:highest|largest|biggest|greatest|best|lowest|smallest|worst)\\b`, 'g');

/**
 * What a text states about its result, read in code (#859): its years and its
 * top-N. A sub-question of the investigation loop has no Router or Planner
 * that extracts them. A relative period is left out: the model turns it into
 * dates from the date it is given.
 */
export function requirementsInText(text: string): GroundedRequirements {
  const q = normalizeForMatch(text ?? '');
  const raw = [
    ...yearsIn(q).map((phrase) => ({ kind: 'year', phrase, value: phrase })),
    ...(q.match(TOP_N) ?? []).map((phrase) => ({ kind: 'top_n', phrase, value: null })),
  ];
  return groundRequirements(raw, q);
}

// ─── SQL preparation ───

export interface PreparedSql {
  /** The SQL in lower case without comments; string literals emptied and quoted identifiers replaced by `"q"`. */
  code: string;
  /** Contents of the string literals, lower case. */
  strings: string[];
}

/** Separates comments, string literals and quoted identifiers from the code. */
export function prepareSql(sql: string): PreparedSql {
  let code = '';
  const strings: string[] = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];
    if (c === '-' && next === '-') {
      while (i < n && sql[i] !== '\n') i++;
      code += ' ';
      continue;
    }
    if (c === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
      code += ' ';
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      let content = '';
      while (j < n) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          content += "'";
          j += 2;
          continue;
        }
        if (sql[j] === "'") break;
        content += sql[j];
        j++;
      }
      strings.push(content.toLowerCase());
      code += "''";
      i = j + 1;
      continue;
    }
    if (c === '"' || c === '`') {
      const end = sql.indexOf(c, i + 1);
      i = end === -1 ? n : end + 1;
      code += `${c}q${c}`;
      continue;
    }
    code += c;
    i++;
  }
  return { code: code.toLowerCase().replace(/\s+/g, ' '), strings };
}

// ─── The check, one kind at a time ───

type StepOutcome = Exclude<RequirementOutcome, 'not_checked'>;

const CURRENT_DATE_OR_INTERVAL =
  /\b(current_date|current_timestamp|current_time|localtimestamp|localtime|now|getdate|getutcdate|sysdate|sysdatetime|systimestamp|today|curdate|unix_timestamp)\b|\binterval\b|\b(dateadd|date_add|date_sub|datediff|add_months|timestampadd|timestampdiff|months_between|date_diff)\s*\(/;

function hasNumber(code: string, n: string): boolean {
  return new RegExp(`(?<![\\w.])${escapeRegex(n)}(?![\\w])`).test(code);
}

function checkYears(years: string[], sql: PreparedSql): StepOutcome {
  if (years.length === 0) return 'inconclusive';
  return years.every((y) => hasNumber(sql.code, y) || sql.strings.some((s) => s.includes(y))) ? 'met' : 'unmet';
}

function checkTopN(value: string | null | undefined, sql: PreparedSql): StepOutcome {
  const n = Number(value);
  if (!value || !Number.isFinite(n) || n <= 0) return 'inconclusive';
  const code = sql.code;
  const counts: number[] = [];
  for (const re of [
    /\blimit\s+(\d+)/g,
    /\bfetch\s+(?:first|next)\s+(\d+)\s+rows?\b/g,
    /\btop\s*\(?\s*(\d+)\s*\)?/g,
  ]) {
    for (const m of code.matchAll(re)) counts.push(Number(m[1]));
  }
  if (counts.includes(n)) return 'met';
  // A ranking window filtered to the first n
  if (/\b(row_number|rank|dense_rank)\s*\(\s*\)\s*over\b/.test(code)) {
    if (new RegExp(`<=\\s*${n}(?![\\w.])`).test(code) || new RegExp(`<\\s*${n + 1}(?![\\w.])`).test(code)) return 'met';
    if (new RegExp(`\\bbetween\\s+1\\s+and\\s+${n}(?![\\w.])`).test(code)) return 'met';
  }
  return 'unmet';
}

function checkOrder(value: string | null | undefined, sql: PreparedSql): StepOutcome {
  const clauses = [...sql.code.matchAll(/\border\s+by\b([\s\S]*?)(?=\blimit\b|\bfetch\b|\boffset\b|\)|;|$)/g)].map((m) => m[1]);
  if (clauses.length === 0) return 'unmet';
  if (value === 'desc') return clauses.some((c) => /\bdesc\b/.test(c)) ? 'met' : 'unmet';
  if (value === 'asc') return clauses.some((c) => /\basc\b/.test(c) || !/\bdesc\b/.test(c)) ? 'met' : 'unmet';
  return 'met';
}

function checkDistinct(sql: PreparedSql): StepOutcome {
  return /\bdistinct\b/.test(sql.code) || /\bgroup\s+by\b/.test(sql.code) ? 'met' : 'unmet';
}

/** Lenient: a division or a percentage anywhere in the code (comments and strings excluded). */
function checkRatio(sql: PreparedSql): StepOutcome {
  const code = sql.code;
  if (code.includes('/')) return 'met';
  if (/\*\s*100(\.0*)?(?![\w.])|(?<![\w.])100(\.0*)?\s*\*/.test(code)) return 'met';
  if (/\b(percent_rank|ratio_to_report|cume_dist|safe_divide|try_divide|div0|div0null)\b/.test(code)) return 'met';
  return 'unmet';
}

function checkQuantifier(sql: PreparedSql): StepOutcome {
  const code = sql.code;
  const patterns = [
    /\bhaving\b/,
    /\bnot\s+exists\b/,
    /\b(all|any)\s*\(\s*select\b/,
    /\bcount\s*\((?:[^()]|\([^()]*\))*\)\s*(>=|<=|<>|!=|=|>|<)/,
    /(>=|<=|<>|!=|=|>|<)\s*count\s*\(/,
    /(>=|<=|<>|!=|=|>|<)\s*\(\s*select\s+count\s*\(/,
    /\b(bool_and|bool_or|every)\s*\(/,
    /\bnot\s+in\s*\(/,
    /\bexcept\b/,
  ];
  return patterns.some((p) => p.test(code)) ? 'met' : 'unmet';
}

/** Stored values the value index matched to the requirement's phrase or literal. */
function valueMatchesFor(req: QuestionRequirement, pack: ContextPack | null | undefined): string[] {
  const phrase = normalizeForMatch(req.phrase);
  const literal = req.value ? normalizeForMatch(req.value) : null;
  const out: string[] = [];
  for (const m of pack?.valueMatches ?? []) {
    const mp = normalizeForMatch(m.phrase ?? '');
    if (!mp) continue;
    if (phrase.includes(mp) || mp.includes(phrase) || (literal && (mp.includes(literal) || literal.includes(mp)))) {
      out.push(normalizeForMatch(m.value));
    }
  }
  return out;
}

/** Every stored value the pack knows (value matches and small-field lists). */
function knownStoredValues(pack: ContextPack | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const m of pack?.valueMatches ?? []) out.add(normalizeForMatch(m.value));
  for (const f of pack?.fieldValues ?? []) for (const v of f.values) out.add(normalizeForMatch(v));
  return out;
}

function literalInSql(candidate: string, sql: PreparedSql): boolean {
  if (!candidate) return false;
  if (sql.strings.some((s) => s.replace(/%/g, '').trim() === candidate || s.includes(candidate))) return true;
  if (/^-?\d+(\.\d+)?$/.test(candidate) && hasNumber(sql.code, candidate)) return true;
  if ((candidate === 'true' || candidate === 'false') && new RegExp(`\\b${candidate}\\b`).test(sql.code)) return true;
  return false;
}

function checkFilterValue(req: QuestionRequirement, sql: PreparedSql, pack: ContextPack | null | undefined): StepOutcome {
  const candidates = [...(req.value ? [normalizeForMatch(req.value)] : []), ...valueMatchesFor(req, pack)];
  if (candidates.length === 0) return 'inconclusive';
  if (candidates.some((c) => literalInSql(c, sql))) return 'met';
  // The query filters on a stored form the check cannot tie to the phrase ("CA" for "California")
  const stored = knownStoredValues(pack);
  if (sql.strings.some((s) => stored.has(s.replace(/%/g, '').trim()))) return 'inconclusive';
  return 'unmet';
}

function checkOne(req: QuestionRequirement, sql: PreparedSql, pack: ContextPack | null | undefined): StepOutcome {
  switch (req.kind) {
    case 'year':
      return checkYears(req.value ? req.value.split(',').filter(Boolean) : [], sql);
    case 'date_range':
      return checkYears(yearsIn(normalizeForMatch(`${req.value ?? ''} ${req.phrase}`)), sql);
    case 'relative_window':
      return CURRENT_DATE_OR_INTERVAL.test(sql.code) ? 'met' : 'unmet';
    case 'top_n':
      return checkTopN(req.value, sql);
    case 'order':
      return checkOrder(req.value, sql);
    case 'distinct':
      return checkDistinct(sql);
    case 'ratio':
      return checkRatio(sql);
    case 'quantifier':
      return checkQuantifier(sql);
    case 'filter_value':
      return checkFilterValue(req, sql, pack);
    default:
      return 'inconclusive';
  }
}

/**
 * Each requirement against the SQL of every step: met when any step meets it,
 * unmet when every step was checked and none does, inconclusive otherwise (no
 * SQL, or a step the check cannot evaluate). `scale` and `output` are
 * `not_checked`.
 */
export function checkRequirements(
  requirements: QuestionRequirement[],
  sqls: Array<string | null | undefined>,
  pack?: ContextPack | null,
): RequirementCheck[] {
  const prepared = sqls.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => prepareSql(neutraliseStepRefs(s)));
  return requirements.map((req) => {
    const base = { kind: req.kind, phrase: req.phrase, ...(req.value !== undefined ? { value: req.value } : {}) };
    if (NOT_CHECKED_KINDS.has(req.kind)) return { ...base, outcome: 'not_checked' as const };
    if (prepared.length === 0) return { ...base, outcome: 'inconclusive' as const };
    const outcomes = prepared.map((p) => checkOne(req, p, pack));
    const outcome: RequirementOutcome = outcomes.includes('met')
      ? 'met'
      : outcomes.every((o) => o === 'unmet')
        ? 'unmet'
        : 'inconclusive';
    return { ...base, outcome };
  });
}

// ─── Messages ───

/** Identity of a requirement across checks: the same unmet requirement on a resubmitted query is accepted. */
export const requirementKey = (r: Pick<RequirementCheck, 'kind' | 'phrase'>): string =>
  `${r.kind}|${normalizeForMatch(r.phrase)}`;

/**
 * One sentence for an unmet requirement: the violation sent back with the
 * query, and the caveat when the final query still does not meet it.
 */
export function describeUnmetRequirement(r: Pick<RequirementCheck, 'kind' | 'phrase' | 'value'>): string {
  const phrase = `"${r.phrase}"`;
  switch (r.kind) {
    case 'year':
      return `The question asks for ${(r.value ?? '').split(',').join(' and ') || 'a year'} (${phrase}); the query does not filter on that year.`;
    case 'date_range':
      return `The question asks for the period ${phrase}; the query does not filter on that period.`;
    case 'relative_window':
      return `The question asks for a period relative to today (${phrase}); the query uses no current-date function or interval.`;
    case 'top_n':
      return `The question asks for the top ${r.value} (${phrase}); the query does not limit the result to ${r.value} rows.`;
    case 'order':
      return r.value
        ? `The question asks for ${r.value === 'desc' ? 'descending' : 'ascending'} order (${phrase}); the query does not sort that way.`
        : `The question asks for an order (${phrase}); the query has no ORDER BY.`;
    case 'distinct':
      return `The question asks for distinct values (${phrase}); the query uses neither DISTINCT nor GROUP BY.`;
    case 'ratio':
      return `The question asks for a ratio or percentage (${phrase}); the query computes no division or percentage.`;
    case 'quantifier':
      return `The question states ${phrase}; the query has no HAVING, NOT EXISTS, ALL or count comparison to enforce it.`;
    case 'filter_value':
      return `The question filters on ${r.value ? `"${r.value}"` : phrase}; the query does not filter on that value.`;
    default:
      return `The question states ${phrase}; the query does not show it.`;
  }
}

/** The unmet checks, as violations for a repair or regeneration. */
export function unmetRequirementViolations(checks: RequirementCheck[], skip?: ReadonlySet<string>): string[] {
  return checks.filter((c) => c.outcome === 'unmet' && !skip?.has(requirementKey(c))).map(describeUnmetRequirement);
}

/** Keys of the requirements a report already accepted as unmet. */
export function acceptedUnmetKeys(report: RequirementsReport | null | undefined): Set<string> {
  return new Set((report?.checked ?? []).filter((c) => c.outcome === 'unmet').map(requirementKey));
}

/** The report of a check (`metadata.requirements`). */
export function buildRequirementsReport(
  grounded: GroundedRequirements,
  checked: RequirementCheck[],
  sentBack: boolean,
): RequirementsReport {
  return { extracted: grounded.extracted, dropped: grounded.dropped, checked, sentBack };
}

/**
 * `metadata.requirements` of a run: the check's report, or, when the guard
 * extracted requirements but no SQL was checked (a refusal, a conversational
 * answer), the counts with an empty list. Undefined when the guard is off.
 */
export function requirementsMetadata(
  report: RequirementsReport | null | undefined,
  grounded: GroundedRequirements | null | undefined,
): RequirementsReport | undefined {
  if (report) return report;
  if (grounded) return { extracted: grounded.extracted, dropped: grounded.dropped, checked: [], sentBack: false };
  return undefined;
}

/** One caveat per requirement the final query does not meet. */
export function requirementCaveats(report: RequirementsReport | null | undefined): string[] {
  return (report?.checked ?? []).filter((c) => c.outcome === 'unmet').map(describeUnmetRequirement);
}
