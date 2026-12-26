import { Injectable, Logger } from '@nestjs/common';
import { errorKind } from '../../common/utils/error-kind';
import { metricDatasets, metricExpression } from '../../ontologies/suggestions/dimensions';
import { PrismaService } from '../../prisma/prisma.service';
import { extractElements } from '../../semantic-models/elements/element-document';
import { CROSS_SOURCE_ENGINE } from '../../semantic-models/sources/dataset-relation';
import type { OSIMetric } from '../../semantic-models/agent/osi/types';
import { isQueryDataset, sourceOfDataset } from '../../semantic-models/sources/dataset-source';
import { MODEL_SOURCES_INCLUDE, toModelSources, type ModelSource } from '../../semantic-models/sources/source-rows';
import { datasetsOf, fieldsOf } from '../../semantic-models/suggestions/suggestion-input';
import { fieldsByColumn } from './model-elements';
import type { LabelFacts } from './pattern-label';
import type { UsageModelFacts } from './usage.types';

/** How long the facts of an ontology are used: a source can change while the model's version does not. */
export const USAGE_FACTS_TTL_MS = 5 * 60_000;
/** Most ontologies kept; the one read longest ago goes first. */
export const USAGE_FACTS_MAX = 50;

const NO_FACTS: LabelFacts = { pairedRelationships: new Set(), metricDatasets: new Map() };

interface Entry {
  modelId: string;
  modelVersion: number;
  at: number;
  facts: UsageModelFacts | null;
}

/** What a usage record needs of the semantic model of an ontology (QU.3, #1054), kept in memory per model version. */
@Injectable()
export class UsageModelFactsReader {
  private readonly logger = new Logger(UsageModelFactsReader.name);
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly prisma: PrismaService) {}

  /** What a label needs of the model; empty when the model cannot be read. */
  async labelFacts(ontologyId: string): Promise<LabelFacts> {
    try {
      return (await this.factsOf(ontologyId)) ?? NO_FACTS;
    } catch (error) {
      this.logger.warn(`The label facts of ontology ${ontologyId} could not be read (${errorKind(error)})`);
      return NO_FACTS;
    }
  }

  /** Null when the ontology is gone or its model holds no dataset. Throws when the database does not answer. */
  async factsOf(ontologyId: string): Promise<UsageModelFacts | null> {
    const ontology = await this.prisma.ontology.findUnique({
      where: { id: ontologyId },
      select: { semanticModel: { select: { id: true, modelVersion: true } } },
    });
    if (!ontology?.semanticModel) return null;
    const { id: modelId, modelVersion } = ontology.semanticModel;

    const known = this.entries.get(ontologyId);
    this.entries.delete(ontologyId);
    if (known && known.modelId === modelId && known.modelVersion === modelVersion && Date.now() - known.at < USAGE_FACTS_TTL_MS) {
      this.entries.set(ontologyId, known);
      return known.facts;
    }

    const stored = await this.prisma.semanticModel.findUnique({
      where: { id: modelId },
      select: { model: true, modelVersion: true, sources: MODEL_SOURCES_INCLUDE },
    });
    if (!stored) return null;
    const facts = usageModelFacts(stored.model, toModelSources(stored.sources));
    this.entries.set(ontologyId, { modelId, modelVersion: stored.modelVersion, at: Date.now(), facts });
    while (this.entries.size > USAGE_FACTS_MAX) this.entries.delete(this.entries.keys().next().value as string);
    return facts;
  }
}

/** The facts of a stored model document; null when it holds no dataset. Pure. */
export function usageModelFacts(model: unknown, sources: readonly ModelSource[]): UsageModelFacts | null {
  const datasets = datasetsOf(model);
  if (datasets.length === 0) return null;

  const timeFields = datasets.flatMap((d) => fieldsOf(d).flatMap((f) => (f.dimension?.is_time === true ? [`${d.name}.${f.name}`] : [])));

  const types = [...new Set(sources.map((s) => s.dbType))];
  return {
    datasets: datasets.map((d) => {
      const sourceKey = sourceOfDataset(d, sources)?.key;
      return {
        name: d.name,
        // The query of a dataset stays in the model
        ...(isQueryDataset(d, sources) ? { source: '', sourceKind: 'query' as const } : { source: typeof d.source === 'string' ? d.source : '' }),
        ...(sourceKey ? { sourceKey } : {}),
      };
    }),
    databaseTypes: {
      common: types.length === 1 ? types[0] : null,
      // A statement over a dataset that reads several connections ran in DuckDB
      bySourceKey: Object.fromEntries([...sources, CROSS_SOURCE_ENGINE].map((s) => [s.key, s.dbType])),
    },
    columns: fieldsByColumn(datasets),
    timeFields: new Set(timeFields),
    pairedRelationships: pairedRelationships(model),
    metricDatasets: datasetsOfMetrics(model, datasets.map((d) => d.name)),
  };
}

/** The names of the relationships whose two datasets another relationship also joins, in either direction. */
function pairedRelationships(model: unknown): Set<string> {
  const byPair = new Map<string, Set<string>>();
  for (const { kind, name, fragment } of extractElements(model)) {
    if (kind !== 'relationship') continue;
    const pair = JSON.stringify([fragment.from, fragment.to].map(String).sort());
    byPair.set(pair, (byPair.get(pair) ?? new Set<string>()).add(name));
  }
  return new Set([...byPair.values()].flatMap((names) => (names.size > 1 ? [...names] : [])));
}

/** Each metric with the datasets its formula names. */
function datasetsOfMetrics(model: unknown, names: string[]): Map<string, string[]> {
  return new Map(
    extractElements(model).flatMap(({ kind, name, fragment }) =>
      kind === 'metric' ? [[name, metricDatasets(metricExpression(fragment as Pick<OSIMetric, 'expression'>), names)] as const] : [],
    ),
  );
}
