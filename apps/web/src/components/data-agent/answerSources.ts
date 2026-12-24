/**
 * Answers over several connections (#649): which steps only read an input for
 * another one, which connections an answer read, how the join in memory
 * matched, and why data of several connections could not be brought together.
 * Pure. An answer of a model with one connection carries none of these fields,
 * so every helper then gives nothing and the screens show what they always did.
 */
import type { CombineLinkCounts, DataAgentStreamEvent, DataChatMessage, SourceRefusalReason, StepCombineOutcome, StepSourceFields } from '../../types';
import { datasetPath, elementPath } from '../ontologies/doctor/treatmentLinks';
import type { ReceiptEvidence } from './EvidenceReceipt';

type Metadata = DataChatMessage['metadata'];

/** What Knecta did with the results of several connections, wherever a statement needs a label. */
export const JOINED_IN_KNECTA = 'Joined in Knecta';

// ─── Parts ───

/** A step that only reads an input of another step: never an answer, a table or a chart of its own. */
export const isPart = (step: StepSourceFields | null | undefined): boolean => step?.partOf !== undefined && step.partOf !== null;

/** The steps that answer, without the reads of a combine. */
export const answeringSteps = <T extends StepSourceFields>(steps: readonly T[] | null | undefined): T[] => (steps ?? []).filter((s) => !isPart(s));

/** What a part reads, and for which step. */
export interface PartRead {
  partOf: number;
  sourceKey?: string;
  datasets: string[];
}

type AnyStep = StepSourceFields & { id?: number; stepId?: number; datasets?: string[] };

/** The parts of an answer by step id, from its plan, its grounded steps or its results. */
export function partsOf(...lists: Array<readonly object[] | null | undefined>): Map<number, PartRead> {
  const out = new Map<number, PartRead>();
  for (const step of lists.flatMap((l) => (l ?? []) as readonly AnyStep[])) {
    const id = step.stepId ?? step.id;
    if (id === undefined || !isPart(step)) continue;
    const known = out.get(id);
    out.set(id, {
      partOf: step.partOf!,
      sourceKey: step.sourceKey ?? known?.sourceKey,
      datasets: step.datasets?.length ? step.datasets : (known?.datasets ?? []),
    });
  }
  return out;
}

/** The parts of a running answer, or of one sub-question: the grounding artifact names them before they run. */
export function livePartsOf(events: readonly DataAgentStreamEvent[], subQuestionId = ''): Map<number, PartRead> {
  return partsOf(
    ...events
      .filter((e) => e.type === 'phase_artifact' && (e.subQuestionId ?? '') === subQuestionId && (e.phase === 'grounding' || e.phase === 'executor'))
      .map((e) => {
        const artifact = e.artifact as unknown;
        const steps = Array.isArray(artifact) ? artifact : (artifact as { steps?: unknown } | undefined)?.steps;
        return Array.isArray(steps) ? (steps as object[]) : null;
      }),
  );
}

/** "Read orders, order_lines for step 1". */
export const partLabel = (part: PartRead): string => `Read ${part.datasets.length > 0 ? `${part.datasets.join(', ')} ` : ''}for step ${part.partOf}`;

// ─── Connections ───

const unique = (keys: Array<string | null | undefined>): string[] => [...new Set(keys.filter((k): k is string => Boolean(k)))];

/** The connections of an evidence receipt's queries, in run order. */
export const evidenceSourceKeys = (evidence: ReceiptEvidence | null | undefined): string[] => unique((evidence?.queries ?? []).map((q) => q.sourceKey));

/**
 * The connections an answer read, when it read more than one; else none. A
 * shared message has no `sourcesUsed`: its joins and queries tell.
 */
export function connectionsRead(metadata: Metadata): string[] {
  if (!metadata) return [];
  const keys = metadata.sourcesUsed
    ? metadata.sourcesUsed.map((s) => s.sourceKey)
    : [
        ...(metadata.stepResults ?? []).flatMap((s) => s.combine?.inputs.map((i) => i.sourceKey) ?? []),
        ...evidenceSourceKeys(metadata.evidence),
        ...(metadata.research?.report?.findings ?? []).flatMap((f) => evidenceSourceKeys(f.evidence)),
      ];
  const read = unique(keys);
  return read.length > 1 ? read : [];
}

/** Whether any answer on the page names a connection, so their names are worth reading. */
export const namesConnections = (messages: readonly DataChatMessage[]): boolean =>
  messages.some((m) => (m.metadata?.sourcesUsed?.length ?? 0) > 0 || (m.metadata?.cannotAnswer?.sourceKeys?.length ?? 0) > 0);

// ─── The join in memory ───

/** How the steps of an answer were joined in memory. */
export const combinesOf = (metadata: Metadata): Array<{ stepId: number; combine: StepCombineOutcome }> =>
  (metadata?.stepResults ?? []).flatMap((s) => (s.combine ? [{ stepId: s.stepId, combine: s.combine }] : []));

const n = (v: number) => v.toLocaleString('en-US');

/** "38 of 40 keys of orders matched customers; 12 rows of orders have no match". */
export function matchText(link: CombineLinkCounts): string {
  const empty = [link.fromKeys === 0 ? link.from : null, link.toKeys === 0 ? link.to : null].filter(Boolean);
  if (empty.length > 0) return `no key was read from ${empty.join(' and ')}, so nothing matched`;
  const matched = `${n(link.matchedKeys)} of ${n(link.fromKeys)} ${link.fromKeys === 1 ? 'key' : 'keys'} of ${link.from} matched ${link.to}`;
  if (link.unmatchedRows <= 0) return matched;
  const rows = `${n(link.unmatchedRows)} ${link.unmatchedRows === 1 ? 'row' : 'rows'} of ${link.from} ${link.unmatchedRows === 1 ? 'has' : 'have'} no match`;
  return `${matched}; ${rows}${link.toFiltered ? `, as expected with a filter on ${link.to}` : ''}`;
}

/** The key columns a relationship was joined on (`orders.customer_id = customers.id`), from the receipt; null when it has none. */
export function linkColumns(link: Pick<CombineLinkCounts, 'relationship' | 'from' | 'to'>, evidence: ReceiptEvidence | null | undefined): string | null {
  return (evidence?.joins ?? []).find((j) => j.relationship === link.relationship && j.from === link.from && j.to === link.to)?.on || null;
}

// ─── Refusals ───

/** Why data of several connections could not be brought together: a heading, and words that follow "it could not be answered:". */
export const SOURCE_REFUSAL_TEXT: Record<SourceRefusalReason, { title: string; words: string }> = {
  several_connections: {
    title: 'The data is in several connections',
    words: 'it needs data of several connections that cannot be joined with certainty',
  },
  connections_not_related: {
    title: 'No relationship links the connections',
    words: 'it needs data of several connections, and no declared relationship links them',
  },
  connection_link_not_checked: {
    title: 'The relationship between the connections is not confirmed',
    words: 'it needs a relationship between connections that no check or person has confirmed',
  },
  connection_unknown: {
    title: 'The connection of the data is not known',
    words: 'the semantic model does not say which connection holds the data it needs',
  },
  cross_source_metric: {
    title: 'The metric reads several connections',
    words: 'its metric reads data of several connections, which one query cannot compute',
  },
  input_truncated: {
    title: 'A result it needs was too large',
    words: 'an earlier result it needs was cut at the row limit',
  },
  combine_failed: {
    title: 'The results could not be joined',
    words: 'the results of several connections could not be joined correctly',
  },
  dataset_query_refused: {
    title: 'A query dataset cannot be read',
    words: 'a dataset it needs is built from a query that can no longer be read, so nothing was run',
  },
};

/** The text of a refusal code of #649; null for any other reason. */
export function sourceRefusalOf(reason: string | null | undefined): { code: SourceRefusalReason; title: string; words: string } | null {
  if (!reason || !Object.prototype.hasOwnProperty.call(SOURCE_REFUSAL_TEXT, reason)) return null;
  const code = reason as SourceRefusalReason;
  return { code, ...SOURCE_REFUSAL_TEXT[code] };
}

/**
 * A query dataset that cannot be read (#674), in a sentence: which dataset, and
 * who can fix it. Names only, never the query. Null for any other refusal.
 */
export function datasetQueryRefusalText(cannotAnswer: { reason?: string | null; missingDatasets?: string[] | null } | null | undefined): string | null {
  if (cannotAnswer?.reason !== 'dataset_query_refused') return null;
  const names = unique((cannotAnswer.missingDatasets ?? []).map((n) => (typeof n === 'string' ? n.trim() : '')));
  const which =
    names.length === 0
      ? 'the query behind a dataset this question needs is'
      : names.length === 1
        ? `the query behind the dataset ${names[0]} is`
        : `the queries behind the datasets ${names.join(', ')} are`;
  const fix = names.length > 1 ? 'them' : 'it';
  return `Cannot answer: ${which} not read-only any more, or cannot run as written. Nothing was run. Someone with edit rights must fix ${fix} in the semantic model.`;
}

/** Where the query of that dataset is fixed, when the refusal names exactly one; else the model's datasets. */
export function datasetQueryFixPath(modelId: string, missingDatasets: readonly string[] | null | undefined): string {
  const names = unique([...(missingDatasets ?? [])]);
  return datasetPath(modelId, names.length === 1 ? names[0] : null, null);
}

/** What a reader who may not check the relationship can do. */
export const LINK_NOT_CHECKED_HELP = 'Someone who can edit the semantic model can check or accept the relationship.';

/**
 * Where a relationship is checked or accepted: the one that stopped the answer
 * when the grounding names a single one, else the model's relationships.
 */
export function relationshipCheckPath(modelId: string, metadata?: Metadata): string {
  const steps = (metadata?.joinPlan?.steps ?? []) as Array<{ blocked?: Array<{ relationshipName?: string; blockedBy?: string }> }>;
  const names = unique(steps.flatMap((s) => (s.blocked ?? []).filter((b) => b.blockedBy !== 'source_unknown').map((b) => b.relationshipName)));
  return names.length === 1 ? elementPath(modelId, 'relationships', names[0]) : `/semantic-models/${modelId}/relationships`;
}
