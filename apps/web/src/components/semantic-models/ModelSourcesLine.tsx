/** The connections a model reads, by name and type, in the header of its page (#646). */
import { Typography } from '@mui/material';
import { dbTypeLabel } from '../../services/catalog';
import type { SemanticModel, SemanticModelSource } from '../../types';
import { sourceLabel } from './modelSources';

/** The sources of the model; an API without them names the one connection. Empty when that was deleted. */
export function sourcesOfModel(model: Pick<SemanticModel, 'sources' | 'connectionId' | 'connection' | 'databaseName'>): readonly SemanticModelSource[] {
  if (model.sources?.length) return model.sources;
  if (!model.connectionId || !model.connection) return [];
  return [{ key: model.connectionId, connectionId: model.connectionId, connectionName: model.connection.name, dbType: model.connection.dbType as SemanticModelSource['dbType'], databaseName: model.databaseName }];
}

export function ModelSourcesLine({ sources }: { sources: readonly SemanticModelSource[] }) {
  if (sources.length === 0) return null;
  const named = sources.map((s) => `${sourceLabel(s, sources)} (${dbTypeLabel(s.dbType)})`).join(', ');
  return (
    <Typography variant="body2" color="text.secondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
      {`${sources.length === 1 ? 'Source' : 'Sources'}: ${named}`}
    </Typography>
  );
}
