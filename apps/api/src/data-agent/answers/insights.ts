import { zoneOffsetMinutes } from '../../common/time/time-zone';
import { datasetsReferencedBySql } from '../../ontologies/verified-queries/verified-query-match';
import { DIAGNOSTIC_OUTCOMES, deriveOutcome, type DiagnosticOutcome } from '../diagnostics/outcome';
import { KNOWN_CODES } from '../diagnostics/redact';
import {
  ANSWER_FEEDBACK_REASONS,
  type AnswerFeedbackRating,
  type AnswerFeedbackReason,
  type AnswerFeedbackReviewStatus,
} from '../feedback/answer-feedback.types';

/**
 * The figures of the Insights tab (ANS.7, #978; epic #971), computed from the
 * answers of one ontology and period. Pure: no I/O, no logging.
 *
 * It returns counts and the names of datasets, models and missing concepts,
 * never a question, SQL, a comment or a refusal's sentence. It returns no
 * rate: the web divides. Design: docs/specs/ANSWERS.md, "How Insights counts".
 */

/** Most answers of a period that are read, newest first. */
export const INSIGHTS_MAX_ANSWERS = 50_000;

/** The reason code of a refusal that recorded only a sentence, which can hold data and is never returned. */
export const OTHER_REASON = 'other';

/** Longer than this, a missing "concept" is a piece of the question, not a name. */
const MAX_CONCEPT_CHARS = 80;
/** Weeks listed for a very long period (20 years): beyond it, only those between the first and last rated answer. */
const MAX_WEEKS = 1040;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// ─── Input ───

/** One rating of an answer. Never the comment. */
export interface InsightsRating {
  rating: AnswerFeedbackRating;
  reason: AnswerFeedbackReason | null;
  reviewStatus: AnswerFeedbackReviewStatus;
  /** The last change, which orders the ratings in the list too. */
  updatedAt: Date;
}

/**
 * One finished answer. The `unknown` fields are values of the message
 * metadata as they are stored, null when absent: they are checked here.
 */
export interface InsightsAnswerRow {
  /** Owner of the chat. */
  userId: string;
  createdAt: Date;
  status: string;
  /** `metadata.error` is set (`HAS_ERROR_SQL`). */
  hasError: boolean;
  /** `metadata.cannotAnswer` */
  cannotAnswer: unknown;
  /** `metadata.evidence.datasets` */
  evidenceDatasets: unknown;
  /** `metadata.diagnostics.context.provider` */
  provider: unknown;
  /** `metadata.diagnostics.context.modelsByPhase.default.model` */
  model: unknown;
  /** `metadata.answerModel.name`: the display name of the registered model, as it was then (#1388) */
  modelName: unknown;
  /** `metadata.durationMs` */
  durationMs: unknown;
  /** `metadata.tokensUsed.total` */
  tokensTotal: unknown;
  /** Saved as an active verified query, or matched one (`verified` of the list is not null). */
  verified: boolean;
  /** Can be saved as a verified query: `IS_SAVABLE_SQL` (`answers.sql.ts`), the rule of the summary and of `savable=yes`. */
  savable: boolean;
  ratings: readonly InsightsRating[];
}

export interface InsightsOptions {
  /**
   * The effective period: `from` inclusive, already moved to the history cutoff; `to` exclusive.
   * An answer before `from` is one that a review keeps (ANS.4): it is counted like any other.
   */
  period: { from: Date; to: Date };
  /** The zone ISO weeks are cut in (#1157); `UTC` when absent. */
  timeZone?: string;
  /** More than `INSIGHTS_MAX_ANSWERS` answers matched and `rows` holds the newest. */
  truncated: boolean;
  /** Active verified queries of the ontology. */
  verifiedQueries: number;
  /** From `countVerifiedQueriesByDataset`; null when the semantic model could not be read. */
  verifiedQueriesByDataset: ReadonlyMap<string, number> | null;
}

// ─── Response ───

export interface InsightsWeek {
  /** The Monday, as the `YYYY-MM-DD` calendar day of the response's `timeZone`. */
  weekStart: string;
  helpful: number;
  notRight: number;
}

export interface InsightsDataset {
  dataset: string;
  answers: number;
  rated: number;
  helpful: number;
  /** Null when it cannot be told: the semantic model was not read, or no longer has the dataset. */
  verifiedQueries: number | null;
}

export interface InsightsModel {
  provider: string | null;
  model: string | null;
  /** The display name of the registered model; null when the answers recorded none, or more than one. */
  modelName: string | null;
  answers: number;
  rated: number;
  helpful: number;
  medianDurationMs: number | null;
  tokensPerAnswer: number | null;
}

export interface InsightsCannotAnswer {
  topic: string;
  kind: 'concept' | 'reason';
  questions: number;
  people: number;
}

export interface AnswerInsights {
  period: { from: string; to: string };
  timeZone: string;
  truncated: boolean;
  totals: {
    answers: number;
    rated: number;
    helpful: number;
    notRight: number;
    openReviews: number;
    toVerify: number;
    verifiedQueries: number;
    medianDurationMs: number | null;
    tokensPerAnswer: number | null;
    tokensTotal: number;
  };
  outcomes: Record<DiagnosticOutcome, number>;
  weekly: InsightsWeek[];
  reasons: Array<{ reason: AnswerFeedbackReason; count: number }>;
  datasets: InsightsDataset[];
  models: InsightsModel[];
  cannotAnswer: InsightsCannotAnswer[];
}

// ─── Helpers ───

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(text).filter((t): t is string => t !== null) : [];
const measured = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
/** Code point order, the same on every server. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The median, rounded to a whole number; null without values. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return Math.round(sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

const sum = (values: readonly number[]): number => values.reduce((total, v) => total + v, 0);
const average = (values: readonly number[]): number | null =>
  values.length === 0 ? null : Math.round(sum(values) / values.length);

/**
 * The Monday of the ISO week a time falls in, in a zone. It stands for a
 * calendar day, not an instant: the milliseconds of that date at 00:00 UTC, so
 * that weeks are 7 x 24 h apart across a clock change.
 */
export function isoWeekStart(time: Date, zone = 'UTC'): number {
  // The wall clock of the zone, read through the UTC getters
  const local = zone === 'UTC' ? time : new Date(time.getTime() + zoneOffsetMinutes(zone, time) * 60_000);
  const day = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  return day - ((local.getUTCDay() + 6) % 7) * 24 * 60 * 60 * 1000;
}

/**
 * Active verified queries per dataset, with a zero for each dataset no query
 * reads. The SQL is only tokenized here (`datasetsReferencedBySql`, which
 * grounding uses too); it is sent nowhere. A query counts once under each
 * dataset it reads, and nowhere when none is recognised.
 */
export function countVerifiedQueriesByDataset(
  queries: ReadonlyArray<{ sql: string }>,
  datasets: ReadonlyArray<{ name: string; source: string }>,
): Map<string, number> {
  const counts = new Map(datasets.map((d) => [d.name, 0]));
  for (const { sql } of queries) {
    for (const name of new Set(datasetsReferencedBySql(sql, datasets))) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return counts;
}

/**
 * The names a refusal recorded as missing: `missingConcepts`, else the
 * business concepts with no data yet. One spelling per name.
 */
function missingConceptNames(cannotAnswer: Record<string, unknown>): string[] {
  const missing = texts(cannotAnswer.missingConcepts);
  const names = missing.length
    ? missing
    : (Array.isArray(cannotAnswer.concepts) ? cannotAnswer.concepts : [])
        .filter(isRecord)
        .map((c) => text(c.displayName) ?? text(c.name))
        .filter((n): n is string => n !== null);
  const byKey = new Map<string, string>();
  for (const name of names) {
    const clean = name.replace(/\s+/g, ' ');
    if (clean.length <= MAX_CONCEPT_CHARS && !byKey.has(clean.toLowerCase())) byKey.set(clean.toLowerCase(), clean);
  }
  return [...byKey.values()];
}

/**
 * The reason code of a refusal. `reason` is a code or a sentence built in the
 * agent (`grounding.node.ts`, `sql-builder.node.ts`) that can quote SQL or a
 * database error, so only a known code is returned; a sentence is told by
 * the fields stored with it.
 */
export function reasonCode(cannotAnswer: Record<string, unknown>): string {
  const reason = text(cannotAnswer.reason);
  if (reason && KNOWN_CODES.has(reason)) return reason;
  if (Array.isArray(cannotAnswer.missingJoins)) return 'no_join_path';
  if (Array.isArray(cannotAnswer.missingDatasets)) return 'no_datasets';
  if (text(cannotAnswer.detail)?.startsWith('join_check_failed')) return 'join_check_failed';
  return OTHER_REASON;
}

/** What could not be answered, for one refusal: its missing concepts, else its reason. */
export function refusalTopics(cannotAnswer: unknown): Array<{ topic: string; kind: 'concept' | 'reason' }> {
  const refusal = isRecord(cannotAnswer) ? cannotAnswer : {};
  const concepts = missingConceptNames(refusal);
  if (concepts.length > 0) return concepts.map((topic) => ({ topic, kind: 'concept' as const }));
  return [{ topic: reasonCode(refusal), kind: 'reason' }];
}

/** The rating of an answer: any `down` wins, as in the list. */
function ratingOf(ratings: readonly InsightsRating[]): AnswerFeedbackRating | null {
  if (ratings.length === 0) return null;
  return ratings.some((r) => r.rating === 'down') ? 'down' : 'up';
}

/** The reason of the newest `down`, as the list shows it. Of two changed at once, the first given. */
function reasonOf(ratings: readonly InsightsRating[]): AnswerFeedbackReason | null {
  let newest: InsightsRating | null = null;
  for (const r of ratings) {
    if (r.rating === 'down' && (!newest || r.updatedAt.getTime() > newest.updatedAt.getTime())) newest = r;
  }
  return newest?.reason ?? null;
}

/** Counts of a group of answers. */
class Tally {
  answers = 0;
  rated = 0;
  helpful = 0;
  readonly durations: number[] = [];
  readonly tokens: number[] = [];

  add(row: InsightsAnswerRow, rating: AnswerFeedbackRating | null): void {
    this.answers++;
    if (rating) this.rated++;
    if (rating === 'up') this.helpful++;
    const duration = measured(row.durationMs);
    if (duration !== null) this.durations.push(duration);
    // The agent stores 0 when the provider reported no usage: that is not a measured value
    const tokens = measured(row.tokensTotal);
    if (tokens) this.tokens.push(tokens);
  }

  get counts() {
    return { answers: this.answers, rated: this.rated, helpful: this.helpful };
  }

  get figures() {
    return { medianDurationMs: median(this.durations), tokensPerAnswer: average(this.tokens) };
  }
}

/** The value of a key, made on first use. */
function entry<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
}

/**
 * Every week of the period, by the answer's own week, so the sums equal the
 * totals. Before the period only the weeks of rated answers that a review
 * keeps (ANS.4) are listed: the others are not shown, which is not zero.
 */
function weeklyRatings(
  rated: ReadonlyMap<number, { helpful: number; notRight: number }>,
  rows: readonly InsightsAnswerRow[],
  options: InsightsOptions,
): InsightsWeek[] {
  const { from, to } = options.period;
  const weekOf = (time: Date) => isoWeekStart(time, options.timeZone);
  const weeks = [...rated.keys()].sort((a, b) => a - b);
  const listed = (starts: readonly number[]): InsightsWeek[] =>
    starts.map((week) => ({
      weekStart: new Date(week).toISOString().slice(0, 10),
      helpful: rated.get(week)?.helpful ?? 0,
      notRight: rated.get(week)?.notRight ?? 0,
    }));
  // Nothing of the period is shown but what is kept
  if (to.getTime() <= from.getTime()) return listed(weeks);

  let first = weekOf(from);
  let last = weekOf(new Date(to.getTime() - 1));
  // The answers before the oldest one read are unknown, not zero
  if (options.truncated && rows.length > 0) {
    first = Math.max(first, weekOf(rows.reduce((oldest, r) => (r.createdAt < oldest ? r.createdAt : oldest), rows[0].createdAt)));
  }
  const before = weeks.filter((week) => week < first);
  if ((last - first) / WEEK_MS >= MAX_WEEKS) {
    if (before.length === weeks.length) return listed(before);
    first = weeks[before.length];
    last = weeks[weeks.length - 1];
  }
  const inPeriod: number[] = [];
  for (let week = first; week <= last; week += WEEK_MS) inPeriod.push(week);
  return listed([...before, ...inPeriod]);
}

// ─── The figures ───

/** Every block of the Insights tab. `rows` in any order; benchmark chats and answers still written are left out by the caller. */
export function buildInsights(rows: readonly InsightsAnswerRow[], options: InsightsOptions): AnswerInsights {
  const all = new Tally();
  let openReviews = 0;
  let toVerify = 0;
  const outcomes = Object.fromEntries(DIAGNOSTIC_OUTCOMES.map((o) => [o, 0])) as Record<DiagnosticOutcome, number>;
  const weeks = new Map<number, { helpful: number; notRight: number }>();
  const reasons = new Map<AnswerFeedbackReason, number>(ANSWER_FEEDBACK_REASONS.map((r) => [r, 0]));
  const datasets = new Map<string, Tally>();
  const models = new Map<string, { provider: string | null; model: string | null; names: Set<string>; tally: Tally }>();
  const topics = new Map<string, { topic: string; kind: 'concept' | 'reason'; questions: number; people: Set<string> }>();

  for (const row of rows) {
    const outcome = deriveOutcome(row.status, { cannotAnswer: row.cannotAnswer, error: row.hasError });
    const rating = ratingOf(row.ratings);
    all.add(row, rating);
    outcomes[outcome]++;
    if (row.ratings.some((r) => r.reviewStatus === 'open')) openReviews++;
    if (outcome === 'answer' && rating === 'up' && !row.verified && row.savable === true) toVerify++;

    if (rating) {
      const week = entry(weeks, isoWeekStart(row.createdAt, options.timeZone), () => ({ helpful: 0, notRight: 0 }));
      if (rating === 'up') week.helpful++;
      else week.notRight++;
    }
    const reason = reasonOf(row.ratings);
    if (reason && reasons.has(reason)) reasons.set(reason, reasons.get(reason)! + 1);

    for (const dataset of new Set(texts(row.evidenceDatasets))) entry(datasets, dataset, () => new Tally()).add(row, rating);

    // Without a recorded model the provider says nothing: one row for all of them
    const model = text(row.model);
    const provider = model ? text(row.provider) : null;
    const byModel = entry(models, JSON.stringify([provider, model]), () => ({ provider, model, names: new Set<string>(), tally: new Tally() }));
    byModel.tally.add(row, rating);
    const name = model ? text(row.modelName) : null;
    if (name) byModel.names.add(name);

    if (outcome === 'cannot_answer') {
      for (const { topic, kind } of refusalTopics(row.cannotAnswer)) {
        const found = entry(topics, `${kind}:${topic.toLowerCase()}`, () => ({ topic, kind, questions: 0, people: new Set<string>() }));
        found.questions++;
        found.people.add(row.userId);
      }
    }
  }

  return {
    period: { from: options.period.from.toISOString(), to: options.period.to.toISOString() },
    timeZone: options.timeZone ?? 'UTC',
    truncated: options.truncated,
    totals: {
      ...all.counts,
      notRight: all.rated - all.helpful,
      openReviews,
      toVerify,
      verifiedQueries: options.verifiedQueries,
      ...all.figures,
      tokensTotal: sum(all.tokens),
    },
    outcomes,
    weekly: weeklyRatings(weeks, rows, options),
    // A stable sort: equal counts keep the order of the codes
    reasons: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
    datasets: [...datasets]
      .map(([dataset, tally]) => ({
        dataset,
        ...tally.counts,
        verifiedQueries: options.verifiedQueriesByDataset?.get(dataset) ?? null,
      }))
      .sort((a, b) => b.answers - a.answers || byText(a.dataset, b.dataset)),
    models: [...models.values()]
      .map(({ provider, model, names, tally }) => ({
        provider,
        model,
        // Two names: renamed, or two registered models of one name at the provider. Neither is said for both
        modelName: names.size === 1 ? [...names][0] : null,
        ...tally.counts,
        ...tally.figures,
      }))
      .sort((a, b) => b.answers - a.answers || byText(a.model ?? '', b.model ?? '') || byText(a.provider ?? '', b.provider ?? '')),
    cannotAnswer: [...topics.values()]
      .map(({ topic, kind, questions, people }) => ({ topic, kind, questions, people: people.size }))
      .sort((a, b) => b.questions - a.questions || b.people - a.people || byText(a.topic, b.topic)),
  };
}
