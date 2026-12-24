/** The connections a model reads: by name and type in the header of its page (#646), by name in lists (#650). */
import { Box, Tooltip, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { dbTypeLabel } from '../../services/catalog';
import type { SemanticModel, SemanticModelSource } from '../../types';
import { severalSources, sourceLabel } from './modelSources';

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

/** How many names a list shows before "+N more". */
const SHOWN = 2;

/** Names in one line of a list: "Ventas, Operaciones +2 more", with all of them in the tooltip and for assistive technology. */
function CompactNames({ names }: { names: readonly string[] }) {
  const all = names.join(', ');
  if (names.length <= SHOWN) return <Box component="span" sx={{ overflowWrap: 'break-word' }}>{all}</Box>;
  return (
    <Box component="span" sx={{ position: 'relative', overflowWrap: 'break-word' }}>
      <span aria-hidden>{names.slice(0, SHOWN).join(', ')} </span>
      <Tooltip title={all} enterTouchDelay={0}>
        <Box component="span" aria-hidden sx={{ whiteSpace: 'nowrap', textDecoration: 'underline dotted', textUnderlineOffset: '3px' }}>
          +{names.length - SHOWN} more
        </Box>
      </Tooltip>
      <span style={visuallyHidden}>{all}</span>
    </Box>
  );
}

type ListedModel = Pick<SemanticModel, 'sources' | 'connection' | 'databaseName'>;

/** The connections of a model in a list; "-" when its one connection was deleted. */
export function ModelConnectionNames({ model }: { model: ListedModel }) {
  const { sources } = model;
  if (!severalSources(sources)) return <>{model.connection?.name ?? '-'}</>;
  return <CompactNames names={sources.map((s) => sourceLabel(s, sources))} />;
}

/** The databases of a model in a list, each once. */
export function ModelDatabaseNames({ model }: { model: ListedModel }) {
  const { sources } = model;
  if (!severalSources(sources)) return <>{model.databaseName || '-'}</>;
  return <CompactNames names={[...new Set(sources.map((s) => s.databaseName ?? 'All databases'))]} />;
}
