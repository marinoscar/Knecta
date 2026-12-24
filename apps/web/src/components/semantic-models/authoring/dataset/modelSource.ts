import type { SemanticModelSource, SourceChoice } from '../../../../types';
import { placeOfDataset, severalSources, sourceChoice, type TableScope } from '../../modelSources';

/** Where the tables of a semantic model are, as the authoring dialogs name it (#623). */
export interface ModelSource {
  connectionId: string;
  connectionName: string;
  databaseName: string;
  /** #647: how the requests for a new dataset name it. Left out for a model with one source, which needs none. */
  choice?: SourceChoice;
}

/** The place the API gave an entry; null when the model does not have its source. */
export function modelSourceOfEntry(entry: Omit<TableScope, 'table'>, sources: readonly SemanticModelSource[] | undefined): ModelSource | null {
  const source = severalSources(sources) ? sources.find((s) => s.key === entry.sourceKey) : sources?.[0];
  if (!source) return null;
  const choice = sourceChoice(entry, sources);
  return { connectionId: source.connectionId, connectionName: source.connectionName, databaseName: source.databaseName ?? entry.database ?? '', ...(choice ? { choice } : {}) };
}

/** The connection a stored dataset is on in a model with several; null when that cannot be told. */
export function modelSourceOfDataset(dataset: unknown, sources: readonly SemanticModelSource[]): ModelSource | null {
  const place = placeOfDataset(dataset, sources);
  return place && { connectionId: place.source.connectionId, connectionName: place.source.connectionName, databaseName: place.database ?? '' };
}
