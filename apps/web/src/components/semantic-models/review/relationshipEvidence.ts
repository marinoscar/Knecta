/**
 * Words for the proof of a relationship (SMQ.13, mock 3), read from the
 * element row the API returns: origin, check status, reason code and the
 * evidence `prove_relationships` (SMQ.7) records. Pure. Evidence holds counts,
 * ratios and outcomes only, never a warehouse value.
 *
 * Every origin and every check status has its own words; colour is never the
 * only signal.
 */
import type { CheckStatus, ModelElement, ReviewStatus } from '../../../services/semanticModelElements';
import { copiesLeftOutNote, crossSourceSentence, crossSourceSteps, crossSourceVerdict, isCrossSource } from './crossSourceProof';
import { QUERY_DATASET_NOT_SUPPORTED_YET, reasonSentence, type ReviewChip } from './reasonSentences';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The proof evidence of SMQ.7, as far as it was recorded. */
export interface RelationshipEvidence {
  uniqueness?: { status?: 'declared' | 'unique' | 'not_unique' | 'not_run'; keyRows?: number; keyDistinct?: number };
  probe?: { status?: 'hit' | 'empty' | 'not_run'; castToText?: boolean };
  containment?: { ratio: number; fromRows: number; fromDistinct: number; matchedDistinct: number } | null;
  orphanRows?: number | null;
  decoys?: { status?: 'passed' | 'failed' | 'skipped' | 'not_run'; reason?: string; count?: number; bestContainment?: number; margin?: number; denseLeftOut?: number; copiesLeftOut?: number };
  denseIntegers?: { status?: 'not_applicable' | 'dense' | 'not_dense' | 'not_run' };
  cardinality?: string;
  /** What proposed an inferred join, as `CandidateSource` in apps/api/src/semantic-models/agent/types/relationship-candidate.ts. */
  candidateSource?: string;
  fullyMatching?: boolean;
  joinEdited?: boolean;
  recheckedAt?: string;
  /** `cross_source`: samples of the keys of two connections, compared in DuckDB (#645). The fields below are only in such a proof. */
  kind?: string;
  sampledKeys?: number | null;
  matchedKeys?: number | null;
  matchRate?: number | null;
  coercions?: string[];
  /** The match if leading zeros were ignored: a hint, never applied. */
  zeroPaddingMatchRate?: number;
}

export function relationshipEvidence(el: Pick<ModelElement, 'evidence'>): RelationshipEvidence {
  return isObj(el.evidence) ? (el.evidence as RelationshipEvidence) : {};
}

/** "How it was found". */
export const ORIGIN_LABEL: Record<string, string> = {
  declared: 'Declared key',
  inferred: 'Inferred from names',
  model_suggested: 'Suggested by the model',
  generated: 'Generated before proofs existed',
  imported: 'Imported',
  user: 'Added by a person',
};

export function originLabel(origin: string): string {
  return ORIGIN_LABEL[origin] ?? `Found by ${origin.replace(/_/g, ' ')}`;
}

/** "How it was found" of one relationship: a join that SQL showed is not one guessed from names (#1348). */
export function foundLabel(el: Pick<ModelElement, 'origin' | 'evidence'>): string {
  return el.origin === 'inferred' && relationshipEvidence(el).candidateSource === 'query_join' ? 'Seen in existing SQL' : originLabel(el.origin);
}

/** "Many to one", "One to one", or "Not known". */
export function cardinalityLabel(el: Pick<ModelElement, 'evidence' | 'summary'>): string {
  const c = relationshipEvidence(el).cardinality ?? el.summary.cardinality;
  if (c === 'many_to_one') return 'Many to one';
  if (c === 'one_to_one') return 'One to one';
  if (c === 'one_to_many') return 'One to many';
  return 'Not known';
}

/** 0.989 → "98.9%", 1 → "100%". */
export function percent(ratio: number): string {
  const p = Math.round(ratio * 1000) / 10;
  return `${Number.isInteger(p) ? p.toFixed(0) : p.toFixed(1)}%`;
}

/** `orders.store_code → stores.code`, every column of a composite key. */
export function joinText(el: Pick<ModelElement, 'summary'>, arrow = ' → '): string {
  const s = el.summary;
  const from = (s.fromColumns ?? []).map((c) => `${s.from}.${c}`).join(', ');
  const to = (s.toColumns ?? []).map((c) => `${s.to}.${c}`).join(', ');
  return `${from || s.from || '?'}${arrow}${to || s.to || '?'}`;
}

/** The join as conditions: `orders.store_code = stores.code`, one per column pair. */
export function joinConditions(el: Pick<ModelElement, 'summary'>): string[] {
  const s = el.summary;
  const from = s.fromColumns ?? [];
  const to = s.toColumns ?? [];
  return from.map((c, i) => `${s.from}.${c} = ${s.to}.${to[i] ?? '?'}`);
}

/** Short words of an unproven reason, after "Not proven: ". */
const NOT_PROVEN: Record<string, string> = {
  target_not_unique: 'target is not unique',
  dense_integer_keys: 'both sides are small runs of numbers',
  no_decoy_columns: 'no other column to compare against',
  no_rows: 'the table has no rows',
  timeout: 'the warehouse did not answer in time',
  permission_denied: 'Knecta may not read a table',
  no_warehouse: 'the SQL warehouse is not running; start it, then check again',
  unity_catalog_required: 'a table is not in Unity Catalog, where Knecta reads Databricks tables',
  unsupported_engine: 'this database type cannot run the proof',
  query_failed: 'a query failed',
};

/** The Proof column: one sentence from the evidence. */
export function proofSentence(el: Pick<ModelElement, 'checkStatus' | 'reasonCode' | 'evidence'>): string {
  const ev = relationshipEvidence(el);
  const across = isCrossSource(ev) ? crossSourceSentence(el, ev) : null;
  if (across) return across;
  const ratio = ev.containment?.ratio;
  switch (el.checkStatus) {
    case 'passed':
      return typeof ratio === 'number' ? `Join returned rows. ${percent(ratio)} match` : 'Join returned rows';
    case 'inconclusive':
      if (el.reasonCode === QUERY_DATASET_NOT_SUPPORTED_YET) return 'Not checked yet: one of its datasets comes from a query';
      return `Not proven: ${NOT_PROVEN[el.reasonCode ?? ''] ?? (el.reasonCode ? el.reasonCode.replace(/_/g, ' ') : 'the proof could not finish')}`;
    case 'failed':
      if (el.reasonCode === 'no_better_than_chance') return 'Match no better than chance';
      if (el.reasonCode === 'join_empty') return 'Join returned no rows';
      if (el.reasonCode === 'low_containment') return typeof ratio === 'number' ? `Only ${percent(ratio)} of values found in the target` : 'Few values found in the target';
      if (el.reasonCode === 'column_missing') return 'A column it joins does not exist';
      return reasonSentence(el.reasonCode) ?? 'The proof failed';
    default:
      return ev.joinEdited ? 'Not checked since it was edited' : 'Not checked';
  }
}

/** One step of the proof list in the panel. */
export interface ProofStep {
  id: 'containment' | 'probe' | 'compared' | 'decoys' | 'unique' | 'dense' | 'zeros' | 'orphans';
  label: string;
  /** A check outcome, or a value in words (a share, a row count). */
  outcome: { kind: 'check'; status: CheckStatus; note?: string } | { kind: 'value'; text: string };
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * The proof steps in the order of mock 3: values found in the target, join
 * probe, better than a decoy column, target unique, (dense integer guard when
 * it applied,) rows with no match. A step that did not run says so; it is
 * never shown as passed.
 */
export function proofSteps(el: Pick<ModelElement, 'summary' | 'evidence'>): ProofStep[] {
  const ev = relationshipEvidence(el);
  if (isCrossSource(ev)) return crossSourceSteps(el, ev);
  const s = el.summary;
  const fromCols = (s.fromColumns ?? []).join(', ') || '?';
  const toCols = (s.toColumns ?? []).map((c) => `${s.to}.${c}`).join(', ') || s.to || '?';
  const notRun = { kind: 'check' as const, status: 'not_checked' as const };
  const steps: ProofStep[] = [];

  steps.push({
    id: 'containment',
    label: `Values of ${fromCols} found in ${toCols}`,
    outcome: ev.containment ? { kind: 'value', text: percent(ev.containment.ratio) } : { kind: 'value', text: 'Not run' },
  });

  const probe = ev.probe?.status;
  steps.push({
    id: 'probe',
    label: 'Join probe returned rows',
    outcome:
      probe === 'hit'
        ? { kind: 'check', status: 'passed', ...(ev.probe?.castToText ? { note: 'Compared as text: the column types differ.' } : {}) }
        : probe === 'empty'
          ? { kind: 'check', status: 'failed' }
          : notRun,
  });

  const decoys = ev.decoys;
  const copiesNote = copiesLeftOutNote(ev);
  const withCopies = (note: string | null) => {
    const text = [note, copiesNote].filter(Boolean).join(' ');
    return text ? { note: text } : {};
  };
  steps.push({
    id: 'decoys',
    label: 'Better than a decoy column',
    outcome:
      decoys?.status === 'passed'
        ? { kind: 'check', status: 'passed', ...withCopies(null) }
        : decoys?.status === 'failed'
          ? {
              kind: 'check',
              status: 'failed',
              ...withCopies(typeof decoys.bestContainment === 'number' ? `An unrelated column matched ${percent(decoys.bestContainment)}.` : null),
            }
          : decoys?.status === 'skipped'
            ? {
                kind: 'check',
                status: 'inconclusive',
                ...withCopies(
                  decoys.reason === 'composite_key'
                    ? 'Skipped: a key of several columns has no decoy.'
                    : copiesNote
                      ? 'Skipped: the target has no other column to compare with.'
                      : 'Skipped: the target has no other column of the same type.',
                ),
              }
            : notRun,
  });

  const u = ev.uniqueness?.status;
  steps.push({
    id: 'unique',
    label: `${toCols} is unique`,
    outcome:
      u === 'declared'
        ? { kind: 'check', status: 'passed', note: 'A declared key of the table.' }
        : u === 'unique'
          ? { kind: 'check', status: 'passed' }
          : u === 'not_unique'
            ? { kind: 'check', status: 'failed' }
            : notRun,
  });

  const dense = ev.denseIntegers?.status;
  if (dense === 'dense' || dense === 'not_dense') {
    steps.push({
      id: 'dense',
      label: 'Keys are more than small runs of numbers',
      outcome: dense === 'not_dense' ? { kind: 'check', status: 'passed' } : { kind: 'check', status: 'inconclusive' },
    });
  }

  const orphans = num(ev.orphanRows);
  steps.push({
    id: 'orphans',
    label: `Rows of ${s.from ?? '?'} with no match in ${s.to ?? '?'}`,
    outcome: { kind: 'value', text: orphans === null ? 'Not run' : plural(orphans, 'row', 'rows') },
  });
  return steps;
}

/** A plain sentence that explains the verdict. */
export function relationshipVerdict(el: Pick<ModelElement, 'origin' | 'checkStatus' | 'reasonCode' | 'evidence' | 'summary' | 'inModel'>): string {
  const ev = relationshipEvidence(el);
  const across = isCrossSource(ev) ? crossSourceVerdict(el, ev) : null;
  if (across) return across;
  const declared = el.origin === 'declared';
  const from = el.summary.from ?? 'the source';
  const to = el.summary.to ?? 'the target';
  if (el.checkStatus === 'not_checked') {
    return ev.joinEdited
      ? 'The join was edited after its proof. Run the proof again to check it against the data.'
      : 'The proof has not run on this join. Run it to check the join against the data.';
  }
  if (el.checkStatus === 'passed') {
    const head = declared ? 'The database declares this key.' : 'The database does not declare this key.';
    const orphans = num(ev.orphanRows) ?? 0;
    const rows = ev.containment?.fromRows ?? 0;
    if (orphans > 0 && rows > 0) {
      return `${head} The data supports it, but ${percent(orphans / rows)} of ${from} rows point to no row of ${to}. Accept it if those rows are expected.`;
    }
    return declared ? `${head} Every value matches.` : `${head} The data supports it: every value is found in ${to}.`;
  }
  const why = reasonSentence(el.reasonCode) ?? (el.checkStatus === 'failed' ? 'The proof failed.' : 'The proof could not finish.');
  // Nothing ran, so nothing is said about the data
  if (el.reasonCode === QUERY_DATASET_NOT_SUPPORTED_YET) return `${why} Accept it only if you know the join is right.`;
  if (el.checkStatus === 'inconclusive') return `${why} The data neither proves nor disproves the join; check it before you accept it.`;
  return el.inModel
    ? `${why} It cannot be accepted. Change its columns and check it again, or reject it.`
    : `${why} It was kept out of the model. To use it, reopen it, change its columns and check it again.`;
}

/**
 * The status of a relationship in words: Accepted, Rejected by checks,
 * Rejected, or, while it waits for review, Needs review (proven), Not proven,
 * Proof failed or Not checked.
 */
export function relationshipStatus(reviewStatus: ReviewStatus, checkStatus: CheckStatus): ReviewChip {
  if (reviewStatus === 'accepted') return { label: 'Accepted', color: 'success' };
  if (reviewStatus === 'rejected') return checkStatus === 'failed' ? { label: 'Rejected by checks', color: 'error' } : { label: 'Rejected', color: 'default' };
  if (checkStatus === 'inconclusive') return { label: 'Not proven', color: 'warning' };
  if (checkStatus === 'failed') return { label: 'Proof failed', color: 'error' };
  if (checkStatus === 'not_checked') return { label: 'Not checked', color: 'default' };
  return { label: 'Needs review', color: 'warning' };
}
