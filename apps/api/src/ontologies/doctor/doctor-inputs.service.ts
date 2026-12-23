import { Injectable, NotFoundException } from '@nestjs/common';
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
import type { SourceRef } from '../../semantic-models/sources/dataset-source';
import { MODEL_SOURCES_INCLUDE, toModelSources } from '../../semantic-models/sources/source-rows';
import { firstSourceConnection, withFirstSource } from '../../semantic-models/sources/legacy-source';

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
  semanticModel: { id: string; connectionId: string; databaseName: string; modelVersion: number; model: unknown; sources?: readonly SourceRef[] };
  /** The engine of the model's connection. */
  dbType: string;
  dialect: SqlDialect | null;
  conceptMappings: ConceptMapping[];
  /** The same mappings as the dependency index takes them. */
  dependencyConcepts: DependencyConceptMapping[];
  projectionStale: boolean;
  valueIndexStats: ValueIndexFieldStat[];
  verifiedQueries: (VerifiedQueryRow & { sql: string; updatedAt: Date })[];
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

/** The input of `buildDependencyIndex`. */
export function dependencyInputOf(inputs: DoctorInputs): DependencyInput {
  return {
    model: inputs.semanticModel.model as OSISemanticModel,
    dialect: inputs.dialect,
    conceptMappings: inputs.dependencyConcepts,
    verifiedQueries: inputs.verifiedQueries.map(({ id, sql, status }) => ({ id, sql, status })),
    valueIndexFields: inputs.valueIndexStats.filter((s) => s.indexed).map(({ dataset, field }) => ({ dataset, field })),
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
   * 404 when the ontology does not exist.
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
    return {
      status: row.status,
      sourceModelHash: row.sourceModelHash,
      model: row.semanticModel.model,
      projectionStale: row.businessModel?.projectionStale ?? false,
      business: { Concept: concepts, ConceptRelationship: relationships },
    };
  }

  /** Throws 404 when the ontology does not exist. */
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
            connectionId: true,
            databaseName: true,
            modelVersion: true,
            model: true,
            connection: { select: { dbType: true } },
            sources: MODEL_SOURCES_INCLUDE,
          },
        },
      },
    });
    if (!row) throw new NotFoundException(`Ontology with ID ${ontologyId} not found`);
    const { connection: _, sources, ...first } = withFirstSource(row.semanticModel);
    const semanticModel = { ...first, sources: toModelSources(sources) };
    const connection = firstSourceConnection(row.semanticModel);

    const [layer, stats, queries, elements] = await Promise.all([
      this.business.loadLayer(ontologyId),
      this.prisma.ontologyFieldValueStat.findMany({
        where: { ontologyId },
        select: { datasetName: true, fieldName: true, indexed: true, reasonSkipped: true },
        orderBy: [{ datasetName: 'asc' }, { fieldName: 'asc' }],
      }),
      this.prisma.dataAgentVerifiedQuery.findMany({
        where: { ontologyId },
        select: { id: true, sql: true, status: true, lastValidationError: true, updatedAt: true },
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
      dbType: connection.dbType,
      dialect: sqlDialectOf(connection.dbType),
      conceptMappings: layer.mappings,
      dependencyConcepts: layer.concepts.flatMap((c) => {
        if (!c.mapping) return [];
        const fields = mappingFieldRefs(c.mapping);
        const datasets = [...new Set(fields.map((f) => f.dataset))];
        return [{ concept: c.name, domain: knectaAnnotations(c.document).domain ?? null, datasets, fields }];
      }),
      projectionStale: layer.model?.projectionStale ?? false,
      valueIndexStats: stats.map((s) => ({ dataset: s.datasetName, field: s.fieldName, indexed: s.indexed, reasonSkipped: s.reasonSkipped })),
      verifiedQueries: queries.map((q) => ({ id: q.id, sql: q.sql, status: q.status, hasValidationError: !!q.lastValidationError, updatedAt: q.updatedAt })),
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
