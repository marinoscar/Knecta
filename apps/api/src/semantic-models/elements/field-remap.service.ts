import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import type { PersonActor } from '../../access/access-actor';
import { itemNotFound } from '../../access/access-items';
import { withModelHistory } from '../../change-history/model-history';
import { PrismaService } from '../../prisma/prisma.service';
import { DiscoveryService } from '../../discovery/discovery.service';
import { readFieldDependents } from '../../ontologies/field-dependents';
import { ossieSpecColumns } from '../agent/osi/ossie-document';
import { knectaValue } from '../agent/osi/knecta-extensions';
import { TypeChange, classifyTypeChange } from '../catalog/type-compatibility';
import { DatasetQueryCheckService } from '../dataset-queries/dataset-query-check.service';
import type { RemapFieldBody } from '../dto/elements.dto';
import { isQueryDataset } from '../sources/dataset-source';
import { formulaEngineOfDataset } from '../sources/run-sources';
import { MODEL_SOURCES_INCLUDE, sourcesToRead } from '../sources/source-rows';
import { ModelConnections } from '../access/model-connections';
import { announceModelChange } from '../semantic-model-events';
import { onlyOfReachableOntologies } from '../utils/reachable-ontologies';
import { computeModelStats } from '../utils/compute-model-stats';
import { DatasetColumnsService } from './dataset-columns.service';
import { chunked, runBulkTransaction } from './element-batch';
import { extractElements } from './element-document';
import { syncElements } from './element-sync';
import { fieldsOnColumn, planFieldRemap } from './field-remap';
import { SemanticModelElementsService, requireModelVersion, throwStaleModelVersion } from './semantic-model-elements.service';
import { sourceColumnOf } from './source-columns';
import { assertModelNotDeleting } from '../deletion/model-deletion-guard';

/** A dependent element of the model. `elementId` is null when it has no review row yet. */
export interface RemapElementRef {
  elementId: string | null;
  key: string;
}

export interface FieldRemapResult {
  /** The current version on a dry run, the new one after an apply. */
  modelVersion: number;
  field: { elementId: string; key: string; dataset: string; name: string };
  from: string;
  to: string;
  /** The stored type; null when the field had none. */
  typeFrom: string | null;
  typeTo: string;
  /** `unknown`: the two types could not be compared, or the new one has another meaning. */
  typeChange: Exclude<TypeChange, 'breaking'>;
  dependents: {
    relationships: RemapElementRef[];
    /** `rewritten`: its formula names the new column. `needsEdit`: it may name the old one and was left as it is. */
    metrics: (RemapElementRef & { rewritten: boolean; needsEdit: boolean })[];
    /** Computed fields that use this one (or the field itself, when another dialect of it computes something). Never rewritten. */
    fields: (RemapElementRef & { needsEdit: true })[];
    /** Those of ontologies the caller reaches; empty without `ontologies:read`. The count has all of them. */
    concepts: { id: string; ontologyId: string; name: string }[];
    conceptCount: number;
    /** As the concepts. Their SQL is not changed. */
    verifiedQueries: { id: string; ontologyId: string; question: string; unread?: true }[];
    verifiedQueryCount: number;
  };
}

/**
 * OD.16 (#584): point a field at another column of its table, after a rename
 * in the warehouse. The live columns are read first (names and types only) and
 * nothing is written when they cannot be. Logs and audit hold ids, the dataset,
 * the field and column names: never a formula, SQL or a question.
 */
@Injectable()
export class FieldRemapService {
  private readonly logger = new Logger(FieldRemapService.name);
  private readonly connections: ModelConnections;

  constructor(
    private readonly prisma: PrismaService,
    private readonly discovery: DiscoveryService,
    private readonly elements: SemanticModelElementsService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional() private readonly queryChecks?: DatasetQueryCheckService,
    @Optional() private columns?: DatasetColumnsService,
    @Optional() connections?: ModelConnections,
  ) {
    this.connections = connections ?? new ModelConnections(prisma);
  }

  /** The reader of a dataset's columns (#673): the one of the module, else one of its own. */
  private datasetColumns(): DatasetColumnsService {
    return (this.columns ??= new DatasetColumnsService(this.prisma, this.discovery, this.queryChecks));
  }

  async remap(
    semanticModelId: string,
    elementId: string,
    body: RemapFieldBody,
    expectedVersion: number | undefined,
    user: PersonActor & { canReadOntologies: boolean },
  ): Promise<FieldRemapResult> {
    if (!body.dryRun) requireModelVersion(expectedVersion);
    const model = await this.prisma.semanticModel.findUnique({
      where: { id: semanticModelId },
      select: { id: true, status: true, model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    assertModelNotDeleting(model);
    const row = await this.prisma.semanticModelElement.findFirst({ where: { id: elementId, semanticModelId } });
    if (!row) throw new NotFoundException({ code: 'ELEMENT_NOT_FOUND', message: 'The element is not in this semantic model' });
    if (row.kind !== 'field') throw new BadRequestException({ code: 'NOT_A_FIELD', message: 'Only a field can be pointed at another column' });
    if (expectedVersion !== undefined && model.modelVersion !== expectedVersion) throwStaleModelVersion(model.modelVersion);

    const documentElements = extractElements(model.model);
    const element = row.inModel ? documentElements.find((e) => e.kind === 'field' && e.key === row.key) : undefined;
    const dataset = documentElements.find((e) => e.kind === 'dataset' && e.key === element?.dataset)?.fragment;
    if (!element || !dataset) {
      throw new ConflictException({ code: 'ELEMENT_NOT_IN_MODEL', message: 'The field is rejected or not in the model document' });
    }
    const from = sourceColumnOf(element.fragment);
    if (from === null) {
      throw new BadRequestException({ code: 'COMPUTED_FIELD', message: 'The field is computed by an expression; edit the expression instead' });
    }
    if (from.toLowerCase() === body.toColumn.toLowerCase()) {
      throw new BadRequestException({ code: 'COLUMN_UNCHANGED', message: `The field already uses the column ${from}` });
    }

    const sources = sourcesToRead(model);
    await this.connections.assertMayReadDatasets(user, sources, [dataset]);
    const databaseType = formulaEngineOfDataset(dataset, sources);
    // #670: a field of a query dataset is pointed at another column of the query's result, not of a table
    const ofQuery = isQueryDataset(dataset, sources);
    // (#673) the result columns of a query are remembered per model version: a remap of each field reads them once
    const liveColumns = ofQuery
      ? await this.datasetColumns().resultColumns(model, dataset, body.toColumn)
      : await this.datasetColumns().tableColumns(semanticModelId, dataset, sources);
    const column =
      liveColumns.find((c) => c.name === body.toColumn) ?? liveColumns.find((c) => c.name.toLowerCase() === body.toColumn.toLowerCase());
    if (!column) {
      throw new ConflictException({
        code: 'COLUMN_NOT_FOUND',
        message: ofQuery ? `The query returns no column ${body.toColumn}` : `The table has no column ${body.toColumn}, or the connection may not read it`,
      });
    }
    const inUse = fieldsOnColumn(dataset, column.name, element.fragment);
    if (inUse.length > 0) {
      throw new ConflictException({
        code: 'COLUMN_IN_USE',
        message: `The field ${inUse[0]} already uses the column ${column.name}`,
        details: { fields: inUse },
      });
    }
    const storedType = knectaValue(element.fragment, 'data_type');
    const typeFrom = typeof storedType === 'string' && storedType.trim() !== '' ? storedType : null;
    const typeChange = classifyTypeChange(typeFrom, column);
    if (typeChange === 'breaking') {
      throw new UnprocessableEntityException({
        code: 'TYPE_INCOMPATIBLE',
        message: `The column ${column.name} is ${column.dataType}, which does not fit the field's type ${typeFrom}`,
        details: { typeFrom, typeTo: column.dataType },
      });
    }

    const plan = planFieldRemap(model.model, { key: element.key, column, liveColumns, databaseType });
    // Also on a dry run: a preview that could not be applied would mislead
    const checked = this.elements.checkForStore(semanticModelId, plan.document, 'the remap');
    const found = await readFieldDependents(this.prisma, {
      semanticModelId,
      model: model.model,
      databaseType,
      dataset: String(dataset.name),
      field: element.name,
      column: from,
    });
    const metricKeys = [...new Set([...found.metrics, ...plan.rewrittenMetrics, ...plan.metricsToEdit])].sort();
    const fieldKeys = [...new Set([...found.fields, ...(plan.fieldToEdit ? [element.key] : [])])].sort();

    let modelVersion = model.modelVersion;
    if (!body.dryRun) {
      const version = requireModelVersion(expectedVersion);
      modelVersion = version + 1;
      await runBulkTransaction(this.prisma, async (tx) => withModelHistory(tx, semanticModelId, { action: 'field_remapped', actorUserId: user.id, guard: this.connections.guard(user) }, async () => {
        const bumped = await tx.semanticModel.updateMany({
          where: { id: semanticModelId, modelVersion: version },
          data: {
            modelVersion: { increment: 1 },
            model: checked.document as Prisma.InputJsonValue,
            ...computeModelStats(checked.document as Record<string, unknown>),
            ...ossieSpecColumns(checked),
          },
        });
        if (bumped.count === 0) throwStaleModelVersion();
        await syncElements(tx, semanticModelId, model.model, checked.document, { origin: 'user' });
        // The review status stays: the person changed where the field reads, not what it means
        await tx.semanticModelElement.update({ where: { id: row.id }, data: { editedByUser: true } });
        for (const [kind, keys] of [['relationship', found.relationships], ['metric', metricKeys]] as const) {
          for (const part of chunked(keys)) {
            await tx.semanticModelElement.updateMany({
              where: { semanticModelId, kind, key: { in: part }, inModel: true },
              data: { checkStatus: 'not_checked', reasonCode: null, evidence: { fieldRemapped: true } },
            });
          }
        }
        await tx.auditEvent.create({
          data: {
            actorUserId: user.id,
            action: 'semantic_model.field_remapped',
            targetType: 'semantic_model',
            targetId: semanticModelId,
            meta: {
              semanticModelId,
              elementId: row.id,
              dataset: String(dataset.name),
              field: element.name,
              fromColumn: from,
              toColumn: column.name,
              modelVersion,
              ...(ofQuery ? { sourceKind: 'query' } : {}),
            } as Prisma.InputJsonValue,
          },
        });
      }));
      announceModelChange(this.events, semanticModelId, user.id);
      this.logger.log(
        `Model ${semanticModelId}: field ${element.key} now reads column ${column.name} (${found.relationships.length} relationships, ` +
          `${metricKeys.length} metrics to check again, version ${modelVersion})`,
      );
    }

    const [concepts, verifiedQueries] = user.canReadOntologies
      ? await onlyOfReachableOntologies(this.connections.access, user, [found.concepts, found.verifiedQueries])
      : [[], []];
    const ids = await this.elementIds(semanticModelId, { relationship: found.relationships, metric: metricKeys, field: fieldKeys });
    const ref = (kind: string, key: string): RemapElementRef => ({ elementId: ids.get(`${kind}:${key}`) ?? null, key });
    const rewritten = new Set(plan.rewrittenMetrics);
    const toEdit = new Set(plan.metricsToEdit);
    return {
      modelVersion,
      field: { elementId: row.id, key: element.key, dataset: String(dataset.name), name: element.name },
      from,
      to: column.name,
      typeFrom,
      typeTo: column.dataType,
      typeChange,
      dependents: {
        relationships: found.relationships.map((key) => ref('relationship', key)),
        metrics: metricKeys.map((key) => ({ ...ref('metric', key), rewritten: rewritten.has(key), needsEdit: toEdit.has(key) })),
        fields: fieldKeys.map((key) => ({ ...ref('field', key), needsEdit: true as const })),
        concepts,
        conceptCount: found.concepts.length,
        verifiedQueries,
        verifiedQueryCount: found.verifiedQueries.length,
      },
    };
  }

  private async elementIds(semanticModelId: string, keys: Record<'relationship' | 'metric' | 'field', string[]>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const kind of ['relationship', 'metric', 'field'] as const) {
      for (const part of chunked(keys[kind])) {
        const rows = await this.prisma.semanticModelElement.findMany({ where: { semanticModelId, kind, key: { in: part } }, select: { id: true, key: true } });
        for (const r of rows) out.set(`${kind}:${r.key}`, r.id);
      }
    }
    return out;
  }
}
