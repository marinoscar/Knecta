/**
 * What a person should review first (#1350,
 * docs/specs/SEMANTIC-CONTEXT-AND-EVIDENCE.md section 7.5): how uncertain an
 * element is, then how much it is used. Computed in code from its row, never by
 * a model. Pure. `review-order.ts` orders a list by the same constants.
 *
 * The weights are chosen so that the check decides: all other points together
 * are fewer than one step of `check`.
 */
import { Prisma, type SemanticModelElement } from '@prisma/client';
import { PROVENANCE_KINDS, type ProvenanceEntry } from './provenance';

export const RISK_POINTS = {
  check: { failed: 300, inconclusive: 200, not_checked: 100, passed: 0 },
  /** What a check found, by reason code. */
  finding: { fan_out: 40, filter_value_unknown: 30 },
  origin: { model_suggested: 20, inferred: 15 },
  namesOnly: 10,
} as const;

/** The fewest points of a rank; below `medium` it is low. */
export const RANK_FROM = { high: 200, medium: 25 } as const;

/** Seen in this many statements and views, an element is used often. */
export const USED_OFTEN_FROM = 10;

export const REVIEW_RANKS = ['high', 'medium', 'low'] as const;
/** Most important first. */
export const REVIEW_REASONS = [
  'check_failed',
  'check_inconclusive',
  'not_checked',
  'fan_out',
  'filter_value_unknown',
  'model_suggested',
  'inferred',
  'names_only',
  'used_often',
  'unused',
] as const;
export type ReviewReason = (typeof REVIEW_REASONS)[number];
export const MAX_REVIEW_REASONS = 4;

export interface ElementReview {
  rank: (typeof REVIEW_RANKS)[number];
  reasons: ReviewReason[];
  /** Statements and views that show the element; 0 when the SQL that was read shows it nowhere; null when that is not known. */
  uses: number | null;
}

/** The columns of a row that the score reads. */
export type ScoredRow = Pick<SemanticModelElement, 'kind' | 'origin' | 'checkStatus' | 'reasonCode' | 'provenance'>;

/** What the database itself says of an element; every other kind is something that people wrote. */
export const OWN_KINDS: readonly string[] = ['catalog', 'profile'];
/** Those that count statements; a view counts as one. */
export const STATEMENT_KINDS: readonly string[] = ['sql_file', 'query_history'];
/** Datasets and fields are not checked at generation, so that nobody checked one is no reason. */
export const CHECKED_KINDS: readonly string[] = ['relationship', 'metric'];

const entriesOf = (row: Pick<ScoredRow, 'provenance'>) => (Array.isArray(row.provenance) ? (row.provenance as unknown as ProvenanceEntry[]) : []);

/** A person wrote it, or it is a key of the database itself. */
const isSourceKnown = (row: Pick<ScoredRow, 'kind' | 'origin'>) => row.origin === 'user' || (row.kind === 'relationship' && row.origin === 'declared');

/** Nothing beyond the names and the data itself is known. `namesOnlyWhere` says the same as a filter. */
export const isNamesOnly = (row: Pick<ScoredRow, 'kind' | 'origin' | 'provenance'>): boolean =>
  !isSourceKnown(row) && entriesOf(row).every((e) => OWN_KINDS.includes(e.kind));

export const namesOnlyWhere = (): Prisma.SemanticModelElementWhereInput => ({
  NOT: {
    OR: [
      { origin: 'user' },
      { kind: 'relationship', origin: 'declared' },
      // A comparison with no provenance at all is neither true nor false, and NOT would leave the row out
      ...PROVENANCE_KINDS.filter((k) => !OWN_KINDS.includes(k)).map((kind) => ({ provenance: { array_contains: [{ kind }] }, NOT: { provenance: { equals: Prisma.AnyNull } } })),
    ],
  },
});

/** Statements of SQL files and of the query history, and views, that show the element; null when none does. */
export function usesOf(row: Pick<ScoredRow, 'provenance'>): number | null {
  let uses: number | null = null;
  for (const { kind, statements } of entriesOf(row)) {
    if (kind === 'view') uses = (uses ?? 0) + 1;
    else if (STATEMENT_KINDS.includes(kind)) uses = (uses ?? 0) + (statements ?? 0);
  }
  return uses || null;
}

/** The points of a row, each with its reason. */
function risksOf(row: ScoredRow): [ReviewReason, number][] {
  const { check, finding, origin, namesOnly } = RISK_POINTS;
  const risks: [ReviewReason, number][] = [];
  if (row.checkStatus === 'failed') risks.push(['check_failed', check.failed]);
  if (row.checkStatus === 'inconclusive') risks.push(['check_inconclusive', check.inconclusive]);
  if (row.checkStatus === 'not_checked' && CHECKED_KINDS.includes(row.kind)) risks.push(['not_checked', check.not_checked]);
  if (row.reasonCode === 'fan_out' || row.reasonCode === 'filter_value_unknown') risks.push([row.reasonCode, finding[row.reasonCode]]);
  if (row.origin === 'model_suggested' || row.origin === 'inferred') risks.push([row.origin, origin[row.origin]]);
  if (isNamesOnly(row)) risks.push(['names_only', namesOnly]);
  return risks;
}

export const riskOf = (row: ScoredRow): number => risksOf(row).reduce((sum, [, points]) => sum + points, 0);

/** `unused`: SQL about the tables of the element was read, and shows it nowhere (`unused-elements.ts`). */
export function reviewOf(row: ScoredRow, unused = false): ElementReview {
  const uses = usesOf(row) ?? (unused ? 0 : null);
  const risk = riskOf(row);
  const reasons = risksOf(row).map(([reason]) => reason);
  if (uses !== null && uses >= USED_OFTEN_FROM) reasons.push('used_often');
  if (uses === 0) reasons.push('unused');
  return {
    rank: risk >= RANK_FROM.high ? 'high' : risk >= RANK_FROM.medium ? 'medium' : 'low',
    reasons: reasons.slice(0, MAX_REVIEW_REASONS),
    uses,
  };
}
