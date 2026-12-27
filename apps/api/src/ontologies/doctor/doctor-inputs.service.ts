import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SqlDialect, sqlDialectOf } from '../../data-agent/agent/sql/sql-analysis';
import type { OSISemanticModel } from '../../semantic-models/agent/osi/types';
import { BusinessOntologyReadService } from '../business/business-ontology-read.service';
import { mappingFieldRefs } from '../business/business-seed';
import { knectaAnnotations } from '../business/business-validator';
import type { ConceptMapping } from '../business/business.types';
import type { LastFullRun, StoredFinding } from './carry-forward';
import type { ValueIndexFieldStat } from './checks/ontology-checks';
import type { VerifiedQueryRow } from './checks/verified-query-checks';
import type { DependencyConceptMapping, DependencyInput } from './dependency-index';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../../semantic-models/sources/source-rows';
import { decideQuerySource, type QuerySourceDecision } from '../verified-queries/verified-query-source';
import { noSemanticModel } from '../no-semantic-model';

/** A `semantic_model_elements` row, as the semantic model checks take it (OD.4). */
export interface DoctorElementRow {
  kind: string;
  key: string;
  checkStatus: string;
  reasonCode: string | null;
  reviewStatus: string;
  inModel: boolean;
  origin: string;
  /** Last change of the row: a new check result, a decision or an edit. */
  updatedAt: Date;
}

/**
 * Everything a check-up reads from PostgreSQL. `verifiedQueries[].sql` and
 * `semanticModel.model` are for the checks only: never put them in a finding,
 * a log or an audit row.
 */
export interface DoctorInputs {
  ontology: { id: string; status: string; sourceModelHash: string | null };
  /** `sources`: where its tables are, at least one. */
  semanticModel: { id: string; modelVersion: number; model: unknown; sources: readonly ModelSource[] };
  /** The SQL dialect of its only source, or of the first one. */
  dialect: SqlDialect | null;
  conceptMappings: ConceptMapping[];
  /** The same mappings as the dependency index takes them. */
  dependencyConcepts: DependencyConceptMapping[];
  projectionStale: boolean;
  valueIndexStats: ValueIndexFieldStat[];
  /** `decision`: the source each runs on, or why none; absent when the model has one and nothing speaks against it. */
  verifiedQueries: (VerifiedQueryRow & { sql: string; updatedAt: Date; decision?: QuerySourceDecision })[];
  /** In-model relationships and metrics that are not rejected; [] when the model has no element rows yet. */
  elements: DoctorElementRow[];
}

/** What PostgreSQL says the graph should hold, read next to the graph itself. */
export interface DoctorGraphState {
  status: string;
  sourceModelHash: string | null;
  model: unknown;
  projectionStale: boolean;
  /** Rows of `ontology_concepts` and `ontology_concept_relationships`, by the label of their nodes. */
  business: { Concept: number; ConceptRelationship: number };
}

function decisionOf(model: unknown, sources: readonly ModelSource[], { sql, sourceKey }: { sql: string; sourceKey: string | null }) {
  const decision = decideQuerySource(model, sources, sql, sourceKey);
  return sources.length > 1 || decision.status !== 'source' ? { decision } : {};
}

/** The input of `buildDependencyIndex`. */
export function dependencyInputOf(inputs: DoctorInputs): DependencyInput {
  return {
    model: inputs.semanticModel.model as OSISemanticModel,
    dialect: inputs.dialect,
    conceptMappings: inputs.dependencyConcepts,
    verifiedQueries: inputs.verifiedQueries.map(({ id, sql, status, decision }) => ({
      id,
      sql,
      status,
      ...(decision && {
        source: decision.status === 'source' ? { key: decision.source.key, dialect: sqlDialectOf(decision.source.dbType) } : null,
      }),
    })),
    valueIndexFields: inputs.valueIndexStats.filter((s) => s.indexed).map(({ dataset, field }) => ({ dataset, field })),
    sources: inputs.semanticModel.sources,
  };
}

/**
 * OD.5 (#573): loads what the Doctor's checks need about one ontology. Reads
 * only: the business layer through its read service, the rest through Prisma.
 * It creates no missing element rows and does not retry a stale projection.
 */
@Injectable()
export class DoctorInputsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly business: BusinessOntologyReadService,
  ) {}

  /**
   * Read again after `load` for the graph check (OD.18, #586): the catalog read
   * between the two takes long enough for a concept edit or a rebuild. Throws
   * 404 when the ontology does not exist, 409 when it has no semantic model.
   */
  async loadGraphState(ontologyId: string): Promise<DoctorGraphState> {
    const [row, concepts, relationships] = await this.prisma.$transaction([
      this.prisma.ontology.findUnique({
        where: { id: ontologyId },
        select: {
          status: true,
          sourceModelHash: true,
          semanticModel: { select: { model: true } },
          businessModel: { select: { projectionStale: true } },
        },
      }),
      this.prisma.ontologyConcept.count({ where: { ontologyId } }),
      this.prisma.ontologyConceptRelationship.count({ where: { ontologyId } }),
    ]);
    if (!row) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    if (!row.semanticModel) throw noSemanticModel();
    return {
      status: row.status,
      sourceModelHash: row.sourceModelHash,
      model: row.semanticModel.model,
      projectionStale: row.businessModel?.projectionStale ?? false,
      business: { Concept: concepts, ConceptRelationship: relationships },
    };
  }

  /** Throws 404 when the ontology does not exist, and 409 when it has no semantic model or the model has no source. */
  async load(ontologyId: string): Promise<DoctorInputs> {
    const row = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: {
        id: true,
        status: true,
        sourceModelHash: true,
        semanticModel: {
          select: {
            id: true,
            modelVersion: true,
            model: true,
            sources: MODEL_SOURCES_INCLUDE,
          },
        },
      },
    });
    if (!row) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    if (!row.semanticModel) throw noSemanticModel();
    const semanticModel = { ...row.semanticModel, sources: toModelSources(row.semanticModel.sources) };
    const { model, sources } = semanticModel;
    if (sources.length === 0) {
      throw new ConflictException({ code: 'MODEL_SOURCE_MISSING', message: 'The semantic model of the ontology has no connection' });
    }

    const [layer, stats, queries, elements] = await Promise.all([
      this.business.loadLayer(ontologyId),
      this.prisma.ontologyFieldValueStat.findMany({
        where: { ontologyId },
        select: { datasetName: true, fieldName: true, indexed: true, reasonSkipped: true, distinctCount: true },
        orderBy: [{ datasetName: 'asc' }, { fieldName: 'asc' }],
      }),
      this.prisma.dataAgentVerifiedQuery.findMany({
        where: { ontologyId },
        select: { id: true, sql: true, sourceKey: true, status: true, lastValidationError: true, updatedAt: true },
        orderBy: { id: 'asc' },
      }),
      this.prisma.semanticModelElement.findMany({
        where: {
          semanticModelId: semanticModel.id,
          kind: { in: ['relationship', 'metric'] },
          inModel: true,
          reviewStatus: { not: 'rejected' },
        },
        select: { kind: true, key: true, checkStatus: true, reasonCode: true, reviewStatus: true, inModel: true, origin: true, updatedAt: true },
        orderBy: [{ kind: 'asc' }, { key: 'asc' }],
      }),
    ]);

    return {
      ontology: { id: row.id, status: row.status, sourceModelHash: row.sourceModelHash },
      semanticModel,
      dialect: sqlDialectOf(sources[0].dbType),
      conceptMappings: layer.mappings,
      dependencyConcepts: layer.concepts.flatMap((c) => {
        if (!c.mapping) return [];
        const fields = mappingFieldRefs(c.mapping);
        const datasets = [...new Set(fields.map((f) => f.dataset))];
        return [{ concept: c.name, domain: knectaAnnotations(c.document).domain ?? null, datasets, fields }];
      }),
      projectionStale: layer.model?.projectionStale ?? false,
      valueIndexStats: stats.map((s) => ({ dataset: s.datasetName, field: s.fieldName, indexed: s.indexed, reasonSkipped: s.reasonSkipped, distinctCount: s.distinctCount })),
      verifiedQueries: queries.map((q) => ({
        id: q.id,
        sql: q.sql,
        status: q.status,
        hasValidationError: !!q.lastValidationError,
        updatedAt: q.updatedAt,
        ...decisionOf(model, sources, q),
      })),
      elements,
    };
  }

  /** The latest completed full examination with everything it found; null when there was none. */
  async loadLastFullRun(ontologyId: string): Promise<{ run: LastFullRun; findings: StoredFinding[] } | null> {
    const run = await this.prisma.ontologyDoctorRun.findFirst({
      where: { ontologyId, tier: 'full', status: 'completed' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, modelHash: true, startedAt: true, finishedAt: true, createdAt: true },
    });
    if (!run) return null;
    const rows = await this.prisma.ontologyDoctorFinding.findMany({
      where: { runId: run.id },
      select: { code: true, severity: true, layer: true, subject: true, concepts: true, affects: true, evidence: true, fingerprint: true, firstSeenAt: true, causedBy: true },
      orderBy: { fingerprint: 'asc' },
    });
    const startedAt = run.startedAt ?? run.createdAt;
    return {
      run: { id: run.id, modelHash: run.modelHash, startedAt, finishedAt: run.finishedAt ?? startedAt },
      findings: rows as unknown as StoredFinding[],
    };
  }
}
