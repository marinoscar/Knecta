import { Prisma } from '@prisma/client';
import { RelationshipCandidate, candidateEnds } from '../agent/types/relationship-candidate';
import { TableKeys, byDataset } from '../sources/dataset-source';
import { DocElement, ElementKind, ElementProposal, definitionOf, elementId, extractElements } from './element-document';
import { ElementDb, ElementOrigin } from './element-sync';
import { CREATE_CHUNK_SIZE, chunked, groupByData } from './element-batch';
import type { ProvenanceEntry } from './provenance';
import type { RelationshipOutcome } from '../agent/relationships/relationship-outcome';
import { type TableProfile, uniqueKeysOfProfile } from '../agent/profile/table-profile';

/**
 * SMQ.5: the element rows a generation run writes for the document it
 * persists. Until the proof steps land (SMQ.7, SMQ.8) generation knows only
 * the relationship candidates: a relationship that matches a database foreign
 * key is `declared`, one that matches a candidate found by naming or value
 * overlap is `inferred` (with the overlap numbers as evidence), one the model
 * proposed without a candidate is `model_suggested`; everything else is
 * `generated`. Every row is `not_checked`. Evidence holds numbers only.
 *
 * SMQ.7: a relationship that went through `prove_relationships` takes its
 * origin, check status, reason code, review status and evidence from its
 * outcome. A relationship that failed the proof is not in the document: it
 * gets a row with `in_model` false, review status `rejected` and its Ossie
 * fragment as the proposal, so accepting it puts it back.
 *
 * SMQ.12: datasets and fields carry the profile's counts as evidence, so the
 * field editor can show "Evidence from the data": distinct and empty counts,
 * uniqueness on the sample, a detected date format, and a dataset's unique
 * keys with their basis (declared constraint, a check over the whole table, or
 * a sample that held it whole). Never a value:
 * no minimum, maximum or sample value is copied.
 */

export interface GenerationElementRow {
  kind: ElementKind;
  key: string;
  origin: ElementOrigin;
  evidence: Record<string, unknown>;
  /** SMQ.7; default `not_checked`, `needs_review`, in the model. */
  checkStatus?: 'passed' | 'failed' | 'inconclusive' | 'not_checked';
  reasonCode?: string | null;
  reviewStatus?: 'needs_review' | 'accepted' | 'rejected';
  inModel?: boolean;
  proposal?: ElementProposal | null;
  /** #1348: where it comes from (`withProvenance`). */
  provenance?: ProvenanceEntry[];
}

const norm = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

function sameColumns(a: unknown, b: string[]): boolean {
  return Array.isArray(a) && a.length === b.length && a.every((c, i) => norm(c) === norm(b[i]));
}

function candidateFor(rel: Record<string, any>, sources: Map<string, string>, candidates: RelationshipCandidate[], keys: TableKeys) {
  const from = sources.get(rel.from);
  const to = sources.get(rel.to);
  if (!from || !to) return undefined;
  return candidates.find((c) => {
    const [child, parent] = candidateEnds(c);
    return (
      keys.of(child) === from &&
      keys.of(parent) === to &&
      sameColumns(rel.from_columns, c.fromColumns) &&
      sameColumns(rel.to_columns, c.toColumns)
    );
  });
}

function relationshipEvidence(c: RelationshipCandidate): Record<string, unknown> {
  const ev: Record<string, unknown> = { candidateSource: c.source, confidence: c.confidence };
  if (typeof c.namingScore === 'number') ev.namingScore = c.namingScore;
  if (c.overlap) {
    ev.overlap = {
      overlapRatio: c.overlap.overlapRatio,
      childDistinctCount: c.overlap.childDistinctCount,
      parentDistinctCount: c.overlap.parentDistinctCount,
      nullRatio: c.overlap.nullRatio,
      childSampleSize: c.overlap.childSampleSize,
      cardinality: c.overlap.cardinality,
    };
  }
  if (c.isJunctionRelationship) ev.junction = true;
  return ev;
}

/** Counts of one dataset's profile (SMQ.12): never a warehouse value. */
export function datasetEvidence(p: TableProfile): Record<string, unknown> {
  return {
    profileStatus: p.status,
    rowCountEstimate: p.rowCountEstimate,
    sampledRows: p.sampledRows,
    uniqueKeys: uniqueKeysOfProfile(p),
    ...(p.uniqueKeysLeftOut?.length ? { uniqueKeysLeftOut: p.uniqueKeysLeftOut } : {}),
  };
}

/** Counts of one column's profile (SMQ.12): never a warehouse value. */
export function fieldEvidence(p: TableProfile, column: string): Record<string, unknown> {
  const c = p.columns.find((x) => norm(x.name) === norm(column));
  if (!c) return {};
  return {
    profileStatus: c.status,
    sampledRows: p.sampledRows,
    distinctCount: c.distinctCount,
    emptyCount: c.emptyCount,
    emptyShare: c.emptyShare,
    isUnique: c.isUnique,
    allEmpty: c.allEmpty,
    ...(c.dateFormat ? { dateFormat: c.dateFormat } : {}),
  };
}

function rowFromOutcome(o: RelationshipOutcome, proposalIndex?: number): GenerationElementRow {
  return {
    kind: 'relationship',
    key: o.key,
    origin: o.origin,
    evidence: o.evidence,
    checkStatus: o.checkStatus,
    reasonCode: o.reasonCode ?? null,
    reviewStatus: o.reviewStatus,
    inModel: o.inModel,
    proposal: o.inModel
      ? null
      : { kind: 'relationship', key: o.key, index: proposalIndex ?? 0, fragment: o.fragment as unknown as Record<string, unknown> },
  };
}

/**
 * The profile of a dataset, by its table. A dataset whose table has none takes
 * the one of the table it is named after, while that is one table only.
 */
function profileFinder(datasets: any[], profiles: TableProfile[], keys: TableKeys): (name: string) => TableProfile | undefined {
  const byTable = byDataset(datasets, profiles, keys);
  return (name) =>
    byTable(datasets.find((d) => d?.name === name)) ??
    (keys.severalSources ? undefined : profiles.find((p) => norm(p.name) === norm(name)));
}

export function buildGenerationRows(
  doc: unknown,
  candidates: RelationshipCandidate[] = [],
  outcomes: RelationshipOutcome[] = [],
  profiles: TableProfile[] = [],
): GenerationElementRow[] {
  const def = definitionOf(doc);
  const datasets: any[] = Array.isArray(def?.datasets) ? def!.datasets : [];
  const keys = new TableKeys(datasets);
  const profileOf = profileFinder(datasets, profiles, keys);
  const sources = new Map<string, string>();
  for (const ds of datasets) {
    if (ds && typeof ds.name === 'string') sources.set(ds.name, keys.ofDataset(ds));
  }
  const byKey = new Map(outcomes.map((o) => [o.key, o]));
  const relationshipCount = Array.isArray(def?.relationships) ? def!.relationships.length : 0;
  const rows: GenerationElementRow[] = extractElements(doc).map((e: DocElement) => {
    if (e.kind !== 'relationship') {
      const profile = e.dataset ? profileOf(e.dataset) : undefined;
      const evidence =
        profile && e.kind === 'dataset' ? datasetEvidence(profile) : profile && e.kind === 'field' ? fieldEvidence(profile, e.name) : {};
      return { kind: e.kind, key: e.key, origin: 'generated' as const, evidence };
    }
    const outcome = byKey.get(e.key);
    if (outcome && outcome.inModel) return rowFromOutcome(outcome);
    const c = candidateFor(e.fragment, sources, candidates, keys);
    if (!c) return { kind: e.kind, key: e.key, origin: 'model_suggested' as const, evidence: {} };
    return {
      kind: e.kind,
      key: e.key,
      origin: c.source === 'database_constraint' ? ('declared' as const) : ('inferred' as const),
      evidence: relationshipEvidence(c),
    };
  });
  const present = new Set(rows.filter((r) => r.kind === 'relationship').map((r) => r.key));
  for (const o of outcomes) {
    if (!o.inModel && !present.has(o.key)) rows.push(rowFromOutcome(o, relationshipCount));
  }
  return rows;
}

/**
 * Write the generation rows. A row a person accepted or edited is never
 * overwritten: its origin, evidence, provenance and status stay. Other existing rows take
 * the new origin, evidence and run; missing rows are created.
 */
export async function writeGenerationRows(
  db: ElementDb,
  semanticModelId: string,
  runId: string | null,
  rows: GenerationElementRow[],
): Promise<{ created: number; updated: number; kept: number }> {
  const existing = await db.semanticModelElement.findMany({
    where: { semanticModelId },
    select: { id: true, kind: true, key: true, reviewStatus: true, editedByUser: true },
  });
  const byId = new Map(existing.map((r) => [elementId(r.kind as ElementKind, r.key), r]));
  const create: GenerationElementRow[] = [];
  const updates: { id: string; data: Prisma.SemanticModelElementUncheckedUpdateManyInput }[] = [];
  let updated = 0;
  let kept = 0;
  for (const row of rows) {
    const prior = byId.get(elementId(row.kind, row.key));
    if (!prior) {
      create.push(row);
      continue;
    }
    if (prior.reviewStatus === 'accepted' || prior.editedByUser) {
      kept += 1;
      continue;
    }
    updates.push({
      id: prior.id,
      data: {
        origin: row.origin,
        evidence: row.evidence as Prisma.InputJsonValue,
        checkStatus: row.checkStatus ?? 'not_checked',
        reasonCode: row.reasonCode ?? null,
        ...(row.reviewStatus ? { reviewStatus: row.reviewStatus } : {}),
        inModel: row.inModel ?? true,
        // Of the version this run wrote; nothing of an earlier one stays
        provenance: row.provenance?.length ? (row.provenance as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        proposal: row.proposal ? (row.proposal as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
        runId,
      },
    });
    updated += 1;
  }
  // #533: rows that take the same data (most fields: no evidence, not checked) are one statement
  for (const group of groupByData(updates)) {
    for (const ids of chunked(group.ids)) {
      await db.semanticModelElement.updateMany({ where: { semanticModelId, id: { in: ids } }, data: group.data });
    }
  }
  for (const part of chunked(create, CREATE_CHUNK_SIZE)) {
    await db.semanticModelElement.createMany({
      data: part.map((r) => ({
        semanticModelId,
        kind: r.kind,
        key: r.key,
        origin: r.origin,
        reviewStatus: r.reviewStatus ?? ('needs_review' as const),
        checkStatus: r.checkStatus ?? ('not_checked' as const),
        reasonCode: r.reasonCode ?? null,
        evidence: r.evidence as Prisma.InputJsonValue,
        inModel: r.inModel ?? true,
        ...(r.provenance?.length ? { provenance: r.provenance as unknown as Prisma.InputJsonValue } : {}),
        ...(r.proposal ? { proposal: r.proposal as unknown as Prisma.InputJsonValue } : {}),
        runId,
      })),
      skipDuplicates: true,
    });
  }
  return { created: create.length, updated, kept };
}
