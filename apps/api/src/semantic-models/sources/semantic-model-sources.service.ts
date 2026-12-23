import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { definitionOf } from '../elements/element-document';
import { MODEL_SOURCES_INCLUDE, ModelSource, toModelSources } from './source-rows';

/** A model with its document. */
export interface ModelDocument {
  id: string;
  model: unknown;
}

/** Where the SQL about one dataset runs. */
export interface DatasetConnection {
  connectionId: string;
  databaseName: string | null;
  dbType: string;
}

/**
 * The reader of the sources of a semantic model (#638): which connection and
 * database a model, or one of its datasets, reads. New code asks this service,
 * never the deprecated `connectionId` and `databaseName` of the model.
 */
@Injectable()
export class SemanticModelSourcesService {
  constructor(private readonly prisma: PrismaService) {}

  /** The sources of a model, first source first. */
  async sourcesOf(semanticModelId: string): Promise<ModelSource[]> {
    const rows = await this.prisma.semanticModelSource.findMany({
      where: { semanticModelId },
      ...MODEL_SOURCES_INCLUDE,
    });
    return toModelSources(rows);
  }

  /**
   * The source a dataset belongs to; null when the model has several and the
   * dataset's `source` does not tell which (never guessed). With one source it
   * is that one. A source with the exact database wins over one that covers
   * every database of its connection.
   */
  async sourceOfDataset(model: ModelDocument, datasetName: string): Promise<ModelSource | null> {
    const database = databaseOf(datasetSource(model, datasetName))?.toLowerCase();
    const sources = await this.sourcesOf(model.id);
    if (sources.length <= 1) return sources[0] ?? null;
    if (!database) return null;
    const exact = sources.filter((s) => s.databaseName?.toLowerCase() === database);
    const matches = exact.length > 0 ? exact : sources.filter((s) => s.databaseName === null);
    return matches.length === 1 ? matches[0] : null;
  }

  /** The connection of a dataset; 422 `SOURCE_REQUIRED` when its source cannot be told. */
  async connectionFor(model: ModelDocument, datasetName: string): Promise<DatasetConnection> {
    const source = await this.sourceOfDataset(model, datasetName);
    if (!source) {
      throw new UnprocessableEntityException({
        code: 'SOURCE_REQUIRED',
        message: `The model does not tell which of its connections the dataset ${datasetName} belongs to`,
        details: { dataset: datasetName },
      });
    }
    return {
      connectionId: source.connectionId,
      databaseName: source.databaseName ?? databaseOf(datasetSource(model, datasetName)),
      dbType: source.dbType,
    };
  }
}

/** The `source` of a dataset of the document; 404 when the model has no such dataset. */
function datasetSource(model: ModelDocument, datasetName: string): unknown {
  const datasets = definitionOf(model.model)?.datasets;
  const dataset = Array.isArray(datasets) ? datasets.find((d) => d?.name === datasetName) : undefined;
  if (!dataset) {
    throw new NotFoundException({ code: 'DATASET_NOT_FOUND', message: `The semantic model has no dataset ${datasetName}` });
  }
  return dataset.source;
}

/** The database of `database.schema.table`; null for any other form. #639 replaces it with its parser. */
function databaseOf(source: unknown): string | null {
  if (typeof source !== 'string') return null;
  const parts = source.trim().split('.');
  return parts.length === 3 ? parts[0].replace(/^["`[]|["`\]]$/g, '') || null : null;
}
