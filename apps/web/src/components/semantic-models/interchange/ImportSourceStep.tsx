/** "Which connection is each source?" of the import (#647): one choice per source of the document. */
import { Alert, MenuItem, TextField, Typography } from '@mui/material';
import { dbTypeLabel } from '../../../services/catalog';
import type { SemanticModelSource } from '../../../types';
import { sourceLabel } from '../modelSources';
import type { UnmappedSources } from './importSources';
import { datasetsText, SourceQuestion, SourceQuestions } from './SourceQuestions';

export interface ImportSourceStepProps {
  unmapped: UnmappedSources;
  sources: readonly SemanticModelSource[];
  /** Source of the document to source key of the model. */
  chosen: Record<string, string>;
  onChoose: (name: string, key: string) => void;
  disabled: boolean;
}

export function ImportSourceStep({ unmapped, sources, chosen, onChoose, disabled }: ImportSourceStepProps) {
  return (
    <SourceQuestions intro="The document names sources that this model does not have. Choose the connection for each, then run the dry run again. The names in the document stay as they are.">
      {unmapped.sources.map((s) => (
        <SourceQuestion key={s.name} name={s.name} datasets={s.datasets}>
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
        </SourceQuestion>
      ))}
      {unmapped.nameless.length > 0 && (
        <Alert severity="warning">
          {datasetsText(unmapped.nameless)}. {unmapped.nameless.length === 1 ? 'Its source names' : 'Their sources name'} no database, so the connection cannot be chosen here. Write{' '}
          {unmapped.nameless.length === 1 ? 'it' : 'them'} as database.schema.table in the document, then import it again.
        </Alert>
      )}
    </SourceQuestions>
  );
}
