import { Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { definitionOf } from '../elements/element-document';
import { databaseOfSource, sourceOfDataset as resolveSource } from './dataset-source';
import { MODEL_SOURCES_INCLUDE, ModelSource, toModelSources } from './source-rows';

/** 422 `SOURCE_REQUIRED`: which connection the dataset is in cannot be told. */
export function sourceRequired(dataset: string): UnprocessableEntityException {
  return new UnprocessableEntityException({
    code: 'SOURCE_REQUIRED',
    message: `The model does not tell which of its connections the dataset ${dataset} belongs to`,
    details: { dataset },
  });
}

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
   * dataset does not tell which (never guessed; see `dataset-source.ts`).
   */
  async sourceOfDataset(model: ModelDocument, datasetName: string): Promise<ModelSource | null> {
    const dataset = datasetNamed(model, datasetName);
    return resolveSource(dataset, await this.sourcesOf(model.id));
  }

  /** The connection of a dataset; 422 `SOURCE_REQUIRED` when its source cannot be told. */
  async connectionFor(model: ModelDocument, datasetName: string): Promise<DatasetConnection> {
    const source = await this.sourceOfDataset(model, datasetName);
    if (!source) throw sourceRequired(datasetName);
    return {
      connectionId: source.connectionId,
      databaseName: source.databaseName ?? databaseOfSource(datasetNamed(model, datasetName).source),
      dbType: source.dbType,
    };
  }
}

/** A dataset of the document; 404 when the model has no such dataset. */
function datasetNamed(model: ModelDocument, datasetName: string): { source?: unknown } {
  const datasets = definitionOf(model.model)?.datasets;
  const dataset = Array.isArray(datasets) ? datasets.find((d) => d?.name === datasetName) : undefined;
  if (!dataset) {
    throw new NotFoundException({ code: 'DATASET_NOT_FOUND', message: `The semantic model has no dataset ${datasetName}` });
  }
  return dataset;
}
