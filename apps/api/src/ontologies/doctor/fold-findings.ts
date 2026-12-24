/**
 * Folding (OD.6, #574): a finding that a breaking one explains is shown under
 * it and is not counted. Pure. Design record: docs/research/ontology-doctor.md,
 * section 6.4.
 */
import type { Affects, DoctorFindingCode, DoctorSubjectKind, RawFinding } from './doctor.types';

/** Causes in the order they are preferred when several explain a finding; every other code comes after. */
const ROOT_ORDER: readonly DoctorFindingCode[] = ['table_removed', 'query_table_removed', 'column_removed', 'column_type_changed'];

/**
 * Breaking warehouse findings that another one explains (#675): a dataset
 * query that no longer runs because a table or a column it reads is gone, and
 * the table a query reads when that table is a dataset's own and is reported
 * as removed.
 */
const FOLDED_WAREHOUSE: ReadonlySet<DoctorFindingCode> = new Set<DoctorFindingCode>(['query_dry_run_failed', 'query_table_removed']);

/** What a finding about a dataset query is explained by: never by another finding of the same kind on the same dataset. */
const QUERY_CAUSES: ReadonlySet<DoctorFindingCode> = new Set<DoctorFindingCode>(['table_removed', 'query_table_removed', 'column_removed']);

/** The `affects` lists that can name a subject of each kind. */
const LISTS_OF_KIND: Readonly<Partial<Record<DoctorSubjectKind, readonly (keyof Affects)[]>>> = {
  field: ['fields', 'valueIndexFields'],
  relationship: ['relationships'],
  metric: ['metrics'],
  concept: ['concepts'],
  verified_query: ['verifiedQueries'],
};

type Fingerprinted = RawFinding & { fingerprint: string };

/** A breaking finding, with what it explains. */
interface Cause {
  finding: Fingerprinted;
  affected: Set<string>;
  /** Datasets of a removed table, and datasets whose query reads it (#675): whatever is reported on them has that cause. */
  removedDatasets: Set<string>;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rankOf(code: DoctorFindingCode): number {
  const at = ROOT_ORDER.indexOf(code);
  return at === -1 ? ROOT_ORDER.length : at;
}

const compareCauses = (a: Cause, b: Cause) =>
  rankOf(a.finding.code) - rankOf(b.finding.code) ||
  byText(a.finding.subject.key, b.finding.subject.key) ||
  byText(a.finding.code, b.finding.code) ||
  byText(a.finding.subject.kind, b.finding.subject.kind);

function causeOf(finding: Fingerprinted): Cause {
  const affected = new Set<string>();
  for (const [list, refs] of Object.entries(finding.affects)) for (const ref of refs) affected.add(`${list}:${ref.key}`);
  const removedDatasets = new Set<string>();
  if (finding.code === 'table_removed') {
    if (finding.subject.dataset) removedDatasets.add(finding.subject.dataset);
    if (Array.isArray(finding.evidence.datasets)) finding.evidence.datasets.forEach((d) => removedDatasets.add(d));
  }
  // The dataset of a query that lost a table it reads
  if (finding.code === 'query_table_removed' && finding.subject.dataset) removedDatasets.add(finding.subject.dataset);
  if (QUERY_CAUSES.has(finding.code) && Array.isArray(finding.evidence.queryDatasets)) finding.evidence.queryDatasets.forEach((d) => removedDatasets.add(d));
  return { finding, affected, removedDatasets };
}

/** Breaking findings about a dataset query itself: with one open, what reads the dataset fails for that reason. */
const QUERY_BROKEN: ReadonlySet<DoctorFindingCode> = new Set<DoctorFindingCode>(['query_table_removed', 'query_dry_run_failed', 'query_not_read_only']);

/**
 * The query datasets whose own query made the dry run of a verified query fail (#675): the
 * statement was sent with their queries in front, and the warehouse refused one of those.
 */
function failingQueryDatasets({ code, evidence }: RawFinding): string[] {
  if (code !== 'verified_query_dry_run_failed' || evidence.reason !== 'query_dataset_fails' || !Array.isArray(evidence.datasets)) return [];
  return evidence.datasets.filter((d): d is string => typeof d === 'string');
}

function explains(cause: Cause, finding: RawFinding): boolean {
  const { subject, code } = finding;
  // The change itself is explained by a change in the source only, not by what else it breaks
  if (FOLDED_WAREHOUSE.has(code) && !QUERY_CAUSES.has(cause.finding.code)) return false;
  if (code === 'query_table_removed' && cause.finding.code !== 'table_removed') return false;
  if (LISTS_OF_KIND[subject.kind]?.some((list) => cause.affected.has(`${list}:${subject.key}`))) return true;
  // A verified query that fails because the query of a dataset fails, under the finding about that dataset
  const failing = failingQueryDatasets(finding);
  if (failing.some((d) => cause.removedDatasets.has(d) || (QUERY_BROKEN.has(cause.finding.code) && cause.finding.subject.dataset === d))) return true;
  const onDataset = subject.kind === 'dataset' || subject.kind === 'field' || subject.kind === 'column';
  return onDataset && subject.dataset !== undefined && cause.removedDatasets.has(subject.dataset);
}

/**
 * Sets `causedBy` to the fingerprint of the root that explains each finding;
 * null = shown and counted on its own.
 *
 * - Only a breaking finding is a cause, and only for a subject in its
 *   `affects` (or on a dataset of its removed table).
 * - A breaking warehouse finding is never folded: it is the change itself.
 *   The exception is a dataset query that no longer runs (`query_dry_run_failed`),
 *   which a removed table or column it reads explains.
 * - `causedBy` always names a finding that is not folded itself. Where two
 *   breaking findings name each other, the preferred one is the root.
 */
export function foldFindings<T extends Fingerprinted>(findings: readonly T[]): (T & { causedBy: string | null })[] {
  const causes = findings.filter((f) => f.severity === 'breaking').map(causeOf).sort(compareCauses);
  const position = new Map(causes.map((c, i) => [c.finding, i]));
  const roots = new Map<Fingerprinted, Cause | null>();

  const rootOf = (finding: Fingerprinted): Cause | null => {
    const own = position.get(finding);
    if (own !== undefined && finding.layer === 'warehouse' && !FOLDED_WAREHOUSE.has(finding.code)) return null;
    const known = roots.get(finding);
    if (known !== undefined) return known;
    // Until it is decided a finding is no root of the ones it is compared with, so a circle ends
    const undecided = own === undefined ? null : causes[own];
    roots.set(finding, undecided);
    const root =
      causes.find((cause, i) => {
        if (cause.finding === finding || !explains(cause, finding)) return false;
        if (own !== undefined && own < i && explains(causes[own], cause.finding)) return false;
        return rootOf(cause.finding) === null;
      }) ?? null;
    roots.set(finding, root);
    return root;
  };

  return findings.map((f) => ({ ...f, causedBy: rootOf(f)?.finding.fingerprint ?? null }));
}
