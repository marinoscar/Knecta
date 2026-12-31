/**
 * OSL.1 (#1504): which ontologies use a semantic model, where each table lives
 * and whether the graph is the one of the stored model. Reads only: no
 * warehouse, no model call, and never a description, expression or query text.
 */
import { Injectable } from '@nestjs/common';
import { AccessService } from '../access/access.service';
import { itemNotFound, reaches, type AccessLevel } from '../access/access-items';
import type { RequestUser } from '../auth/interfaces/authenticated-user.interface';
import { PERMISSIONS } from '../common/constants/roles.constants';
import { PrismaService } from '../prisma/prisma.service';
import { definitionOf } from '../semantic-models/elements/element-document';
import { isQueryDataset, sourceOfDataset } from '../semantic-models/sources/dataset-source';
import { SemanticModelSourcesService } from '../semantic-models/sources/semantic-model-sources.service';
import { isOutOfDate } from '../semantic-models/utils/semantic-model-hash';
import { businessItemTitle } from './business/business-item-title';
import { rowToConcept } from './business/business-rows';
import type { ConceptDocument, ConceptMapping } from './business/business.types';
import { indexSemanticModel } from './business/business-expressions';
import { conceptDataCounts, deriveStatus } from './business/mapping-status';
import { GraphSlicesService } from './graph-slices.service';
import { withVisibleModel } from './semantic-model-visibility';

/** Most tables one answer lists. */
export const DATA_LINK_TABLE_LIMIT = 5000;

export type GraphState = 'current' | 'out_of_date' | 'unknown';

/** Told by the stored hash, never by a version: a version also rises for a change that leaves the graph as it is. */
export const graphState = (sourceModelHash: string | null, model: unknown): GraphState =>
  !sourceModelHash ? 'unknown' : isOutOfDate(sourceModelHash, model) ? 'out_of_date' : 'current';

type Dataset = { name: string; fields?: unknown };

const datasetsOf = (model: unknown): Dataset[] => {
  const datasets = definitionOf(model)?.datasets;
  return Array.isArray(datasets) ? datasets.filter((d): d is Dataset => typeof d?.name === 'string') : [];
};

const canChange = (user: RequestUser, level: AccessLevel | null | undefined, permission: string): boolean =>
  !!level && reaches(level, 'edit') && user.permissions.includes(permission);

@Injectable()
export class DataLinkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: AccessService,
    private readonly sources: SemanticModelSourcesService,
    private readonly graph: GraphSlicesService,
  ) {}

  /** The semantic model of an ontology and its tables, as `user` may see them. */
  async ofOntology(ontologyId: string, user: RequestUser) {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { sourceModelHash: true, semanticModel: { select: { id: true, name: true, modelVersion: true, model: true } } },
    });
    if (!ontology) throw itemNotFound('ontology', ontologyId);
    const model = ontology.semanticModel;
    if (!model) {
      return { semanticModel: null, graph: 'unknown' as const, sources: [], tables: [], notInGraph: 0, truncated: false };
    }

    const graph = graphState(ontology.sourceModelHash, model.model);
    const { semanticModel: seen } = await withVisibleModel(this.access, user, { semanticModel: { id: model.id } });
    if ('hidden' in seen) {
      // Nothing of the model itself: only what the graph of the ontology holds
      const built = await this.graph.datasetTables(ontologyId, DATA_LINK_TABLE_LIMIT);
      return {
        semanticModel: seen,
        graph,
        sources: [],
        tables: built.tables.map((t) => ({ ...t, sourceKey: null, inGraph: true })),
        notInGraph: 0,
        truncated: built.more,
      };
    }

    const datasets = datasetsOf(model.model);
    const [level, sources, built] = await Promise.all([
      this.access.levelOf(user, 'semantic_model', model.id),
      this.sources.sourcesOf(model.id),
      // As many rows as the model has, so that `notInGraph` counts all of them
      this.graph.datasetTables(ontologyId, Math.max(DATA_LINK_TABLE_LIMIT, datasets.length)),
    ]);
    const inGraph = new Set(built.tables.map((t) => t.name));
    return {
      semanticModel: { id: model.id, name: model.name, version: model.modelVersion, canEdit: canChange(user, level, PERMISSIONS.SEMANTIC_MODELS_WRITE) },
      graph,
      sources: sources.map(({ key, connectionName, dbType, databaseName }) => ({ key, connectionName, dbType, databaseName })),
      tables: datasets.slice(0, DATA_LINK_TABLE_LIMIT).map((dataset) => ({
        name: dataset.name,
        kind: isQueryDataset(dataset, sources) ? ('query' as const) : ('table' as const),
        sourceKey: sourceOfDataset(dataset, sources)?.key ?? null,
        fieldCount: Array.isArray(dataset.fields) ? dataset.fields.length : 0,
        inGraph: inGraph.has(dataset.name),
      })),
      notInGraph: datasets.filter((d) => !inGraph.has(d.name)).length,
      truncated: datasets.length > DATA_LINK_TABLE_LIMIT,
    };
  }

  /** The ontologies on a semantic model that `user` reaches, the number of the others, and the concepts on each table. */
  async ontologiesOf(semanticModelId: string, user: RequestUser) {
    const model = await this.prisma.semanticModel.findUnique({ where: { id: semanticModelId }, select: { model: true } });
    if (!model) throw itemNotFound('semantic_model', semanticModelId);
    const all = await this.prisma.ontology.findMany({
      where: { semanticModelId },
      select: { id: true, name: true, status: true, sourceModelHash: true, dataAgentEnabled: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
    if (!user.permissions.includes(PERMISSIONS.ONTOLOGIES_READ)) return { items: [], hidden: all.length, tables: [] };

    const levels = await this.access.levelsOf(user, 'ontology', all.map((o) => o.id));
    const reached = all.filter((o) => levels.has(o.id));
    const index = indexSemanticModel(model.model);
    const tables = datasetsOf(model.model).map(({ name }) => ({
      dataset: name,
      concepts: [] as { ontologyId: string; name: string; displayName: string }[],
    }));
    const tableOf = new Map(tables.map((t) => [t.dataset.toLowerCase(), t]));

    const items = [];
    for (const ontology of reached) {
      const concepts = await this.conceptsOf(ontology.id);
      const types = new Map<string, ConceptDocument['type']>(concepts.map((c) => [c.document.name, c.document.type]));
      const documents = new Map(concepts.map((c) => [c.document.name, c.document]));
      const statuses = concepts.map((c) => ({ document: c.document, ...deriveStatus(c.document, c.mapping, index, types) }));
      for (const { document, sources } of statuses) {
        const concept = { ontologyId: ontology.id, name: document.name, displayName: businessItemTitle(document, null, documents) };
        // `sources`: the datasets the stored mapping reads, as the graph's MAPS_TO draws them
        for (const { dataset } of sources) tableOf.get(dataset.toLowerCase())?.concepts.push(concept);
      }
      items.push({
        id: ontology.id,
        name: ontology.name,
        status: ontology.status,
        graph: graphState(ontology.sourceModelHash, model.model),
        canEdit: canChange(user, levels.get(ontology.id), PERMISSIONS.ONTOLOGIES_WRITE),
        dataAgentEnabled: ontology.dataAgentEnabled,
        concepts: conceptDataCounts(statuses.map((s) => s.status)),
      });
    }
    return { items, hidden: all.length - reached.length, tables };
  }

  /** The stored concepts of an ontology with their mappings. Descriptions stay here: no answer holds one. */
  private async conceptsOf(ontologyId: string) {
    const rows = await this.prisma.ontologyConcept.findMany({
      where: { ontologyId },
      include: { relationships: true, mapping: { select: { objectMappings: true, linkMappings: true } } },
      orderBy: { name: 'asc' },
    });
    return rows.map((row) => ({
      document: rowToConcept(row as unknown as Parameters<typeof rowToConcept>[0], row.relationships as unknown as Parameters<typeof rowToConcept>[1]),
      mapping: row.mapping
        ? ({ concept: row.name, object_mappings: row.mapping.objectMappings, link_mappings: row.mapping.linkMappings } as unknown as ConceptMapping)
        : null,
    }));
  }
}
