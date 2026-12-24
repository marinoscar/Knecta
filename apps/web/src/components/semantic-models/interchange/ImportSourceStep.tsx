/** "Which connection is each source?" of the import (#647): one choice per source of the document. */
import { Alert, Box, MenuItem, TextField, Typography } from '@mui/material';
import { dbTypeLabel } from '../../../services/catalog';
import type { SemanticModelSource } from '../../../types';
import { sourceLabel } from '../modelSources';
import type { UnmappedSources } from './importSources';

export interface ImportSourceStepProps {
  unmapped: UnmappedSources;
  sources: readonly SemanticModelSource[];
  /** Source of the document to source key of the model. */
  chosen: Record<string, string>;
  onChoose: (name: string, key: string) => void;
  disabled: boolean;
}

const NAMES_SHOWN = 5;

function datasetsText(datasets: string[]): string {
  const more = datasets.length - NAMES_SHOWN;
  return `${datasets.length === 1 ? 'Dataset' : `${datasets.length.toLocaleString('en-US')} datasets:`} ${datasets.slice(0, NAMES_SHOWN).join(', ')}${more > 0 ? ` and ${more.toLocaleString('en-US')} more` : ''}`;
}

export function ImportSourceStep({ unmapped, sources, chosen, onChoose, disabled }: ImportSourceStepProps) {
  return (
    <Box component="section" aria-labelledby="import-sources-title" sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2, display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box>
        <Typography id="import-sources-title" component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
          Which connection is each source?
        </Typography>
        <Typography variant="body2" color="text.secondary">
          The document names sources that this model does not have. Choose the connection for each, then run the dry run again. The names in the document stay as they are.
        </Typography>
      </Box>
      {unmapped.sources.map((s) => (
        <Box key={s.name} sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: { xs: 1.5, sm: 2 }, alignItems: 'center' }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body1" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
              {s.name}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {datasetsText(s.datasets)}
            </Typography>
          </Box>
          <TextField
            select
            fullWidth
            label={`Connection for ${s.name}`}
            value={chosen[s.name] ?? ''}
            onChange={(e) => onChoose(s.name, e.target.value)}
            disabled={disabled}
            SelectProps={{ renderValue: (key) => sources.filter((x) => x.key === key).map((x) => sourceLabel(x, sources)) }}
          >
            {sources.map((x) => (
              <MenuItem key={x.key} value={x.key} sx={{ minHeight: 44, display: 'block', whiteSpace: 'normal' }}>
                <Typography component="span" variant="body1" sx={{ display: 'block' }}>
                  {x.connectionName}
                </Typography>
                <Typography component="span" variant="body2" color="text.secondary">
                  {dbTypeLabel(x.dbType)} · {x.databaseName ? `database ${x.databaseName}` : 'all databases'}
                </Typography>
              </MenuItem>
            ))}
          </TextField>
        </Box>
      ))}
      {unmapped.nameless.length > 0 && (
        <Alert severity="warning">
          {datasetsText(unmapped.nameless)}. {unmapped.nameless.length === 1 ? 'Its source names' : 'Their sources name'} no database, so the connection cannot be chosen here. Write{' '}
          {unmapped.nameless.length === 1 ? 'it' : 'them'} as database.schema.table in the document, then import it again.
        </Alert>
      )}
    </Box>
  );
}
