import { Prisma } from '@prisma/client';
import { RelationshipCandidate } from '../agent/types/relationship-candidate';
import { DocElement, ElementKind, definitionOf, elementId, extractElements } from './element-document';
import { ElementDb, ElementOrigin } from './element-sync';

/**
 * SMQ.5: the element rows a generation run writes for the document it
 * persists. Until the proof steps land (SMQ.7, SMQ.8) generation knows only
 * the relationship candidates: a relationship that matches a database foreign
 * key is `declared`, one that matches a candidate found by naming or value
 * overlap is `inferred` (with the overlap numbers as evidence), one the model
 * proposed without a candidate is `model_suggested`; everything else is
 * `generated`. Every row is `not_checked`. Evidence holds numbers only.
 */

export interface GenerationElementRow {
  kind: ElementKind;
  key: string;
  origin: ElementOrigin;
  evidence: Record<string, unknown>;
  /** Set by a check step (SMQ.8 metrics); `not_checked` when absent. */
  checkStatus?: 'passed' | 'failed' | 'inconclusive' | 'not_checked';
  reasonCode?: string | null;
  /** false: a rejected proposal absent from the document (with its `proposal`). */
  inModel?: boolean;
  reviewStatus?: 'needs_review' | 'rejected';
  proposal?: Record<string, unknown> | null;
}

const norm = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '');

/** `db.schema.table` or `schema.table` → `schema.table` (lower case). */
function schemaTable(source: unknown): string {
  const parts = norm(source).replace(/["`[\]]/g, '').split('.');
  return parts.slice(-2).join('.');
}

function sameColumns(a: unknown, b: string[]): boolean {
  return Array.isArray(a) && a.length === b.length && a.every((c, i) => norm(c) === norm(b[i]));
}

function candidateFor(rel: Record<string, any>, sources: Map<string, string>, candidates: RelationshipCandidate[]) {
  const from = sources.get(rel.from);
  const to = sources.get(rel.to);
  if (!from || !to) return undefined;
  return candidates.find(
    (c) =>
      `${norm(c.fromSchema)}.${norm(c.fromTable)}` === from &&
      `${norm(c.toSchema)}.${norm(c.toTable)}` === to &&
      sameColumns(rel.from_columns, c.fromColumns) &&
      sameColumns(rel.to_columns, c.toColumns),
  );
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

export function buildGenerationRows(doc: unknown, candidates: RelationshipCandidate[] = []): GenerationElementRow[] {
  const def = definitionOf(doc);
  const sources = new Map<string, string>();
  for (const ds of Array.isArray(def?.datasets) ? def!.datasets : []) {
    if (ds && typeof ds.name === 'string') sources.set(ds.name, schemaTable(ds.source));
  }
  return extractElements(doc).map((e: DocElement) => {
    if (e.kind !== 'relationship') return { kind: e.kind, key: e.key, origin: 'generated' as const, evidence: {} };
    const c = candidateFor(e.fragment, sources, candidates);
    if (!c) return { kind: e.kind, key: e.key, origin: 'model_suggested' as const, evidence: {} };
    return {
      kind: e.kind,
      key: e.key,
      origin: c.source === 'database_constraint' ? ('declared' as const) : ('inferred' as const),
      evidence: relationshipEvidence(c),
    };
  });
}

/**
 * Write the generation rows. A row a person accepted or edited is never
 * overwritten: its origin, evidence and status stay. Other existing rows take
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
    await db.semanticModelElement.update({
      where: { id: prior.id },
      data: {
        origin: row.origin,
        evidence: row.evidence as Prisma.InputJsonValue,
        checkStatus: row.checkStatus ?? 'not_checked',
        reasonCode: row.reasonCode ?? null,
        ...(row.inModel === false
          ? { inModel: false, reviewStatus: row.reviewStatus ?? 'rejected', proposal: (row.proposal ?? Prisma.DbNull) as Prisma.InputJsonValue }
          : {}),
        runId,
      },
    });
    updated += 1;
  }
  if (create.length) {
    await db.semanticModelElement.createMany({
      data: create.map((r) => ({
        semanticModelId,
        kind: r.kind,
        key: r.key,
        origin: r.origin,
        reviewStatus: r.reviewStatus ?? ('needs_review' as const),
        checkStatus: r.checkStatus ?? ('not_checked' as const),
        reasonCode: r.reasonCode ?? null,
        evidence: r.evidence as Prisma.InputJsonValue,
        inModel: r.inModel ?? true,
        ...(r.proposal ? { proposal: r.proposal as Prisma.InputJsonValue } : {}),
        runId,
      })),
      skipDuplicates: true,
    });
  }
  return { created: create.length, updated, kept };
}
