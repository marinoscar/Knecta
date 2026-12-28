/** "Which connection is each source?" of a new model from a file (#958): a connection and a database per source of the document. */
import { useEffect } from 'react';
import { Alert, Box, Link, MenuItem, Skeleton, TextField, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';
import { dbTypeLabel, listingReasonText, type CatalogConnection } from '../../../services/catalog';
import { ErrorBanner } from '../../../ui';
import type { CatalogTree } from '../wizard/useCatalogTree';
import { UNNAMED, type SourceAnswer, type SourceName } from './newModelSources';
import { SourceQuestion, SourceQuestions } from './SourceQuestions';

export interface NewModelSourceStepProps {
  answers: SourceAnswer[];
  tree: CatalogTree;
  /** The connections whose tables Knecta can list. */
  usable: CatalogConnection[];
  onConnection: (source: SourceName, connectionId: string) => void;
  onDatabase: (source: SourceName, database: string) => void;
  disabled: boolean;
  /** What to do with the answers, when the caller's words differ. */
  intro?: string;
}

const forSource = (source: SourceName) => (source.name === UNNAMED ? 'datasets without a source' : source.name);

function documentNote({ name, databases }: SourceName): string | undefined {
  if (name === UNNAMED) return 'The document does not say where they are.';
  if (databases.length > 1) return `Databases in the document: ${databases.join(', ')}`;
  return databases.length === 1 && databases[0].toLowerCase() !== name.toLowerCase() ? `Database in the document: ${databases[0]}` : undefined;
}

function ConnectionField({ answer: a, usable, onChange, disabled }: { answer: SourceAnswer; usable: CatalogConnection[]; onChange: (id: string) => void; disabled: boolean }) {
  return (
    <TextField
      select
      fullWidth
      label={`Connection for ${forSource(a.source)}`}
      value={a.connectionId ?? ''}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      SelectProps={{ renderValue: (id) => usable.find((c) => c.id === id)?.name }}
    >
      {usable.map((c) => (
        <MenuItem key={c.id} value={c.id} sx={{ minHeight: 44, display: 'block', whiteSpace: 'normal' }}>
          <Typography component="span" variant="body1" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
            {c.name}
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary">
            {dbTypeLabel(c.dbType)}
            {c.databaseName ? ` · database ${c.databaseName}` : ''}
          </Typography>
        </MenuItem>
      ))}
    </TextField>
  );
}

function DatabaseField({ answer: a, connectionId, tree, onChange, disabled }: { answer: SourceAnswer; connectionId: string; tree: CatalogTree; onChange: (database: string) => void; disabled: boolean }) {
  const { open } = tree;
  useEffect(() => open(connectionId), [open, connectionId]);
  const level = tree.databases[connectionId];
  if (!level || level.status === 'loading') return <Skeleton variant="rounded" height={56} aria-label="Reading the databases" />;
  if (level.status === 'error') return <ErrorBanner error={level.message} onRetry={() => tree.retry(connectionId)} />;
  if (level.items.length === 0) return <Typography variant="body2">The connection shows no database. Check what its user may read.</Typography>;

  const [wanted] = a.source.databases;
  const other = wanted !== undefined && a.database !== null && a.database.toLowerCase() !== wanted.toLowerCase();
  const help = [
    other && `The document says ${wanted}. The model will use ${a.database} in its place.`,
    level.listing.status === 'saved_only' && `Only this database can be chosen: ${listingReasonText(level.listing.reason)}.`,
  ].filter(Boolean);
  return (
    <TextField
      select
      fullWidth
      label={`Database for ${forSource(a.source)}`}
      value={level.items.some((d) => d.name === a.database) ? a.database : ''}
      onChange={(e) => onChange(e.target.value)}
      disabled={disabled}
      helperText={help.join(' ') || undefined}
      FormHelperTextProps={{ sx: { overflowWrap: 'anywhere' } }}
      sx={{ '& .MuiSelect-select': { fontFamily: 'monospace' } }}
    >
      {level.items.map(({ name }) => (
        <MenuItem key={name} value={name} sx={{ minHeight: 44, fontFamily: 'monospace', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {name}
        </MenuItem>
      ))}
    </TextField>
  );
}

export function NewModelSourceStep({ answers, tree, usable, onConnection, onDatabase, disabled, intro = 'Choose the connection and the database for each source of the document, then run the dry run again.' }: NewModelSourceStepProps) {
  return (
    <SourceQuestions intro={intro}>
      {tree.status === 'loading' && <Skeleton variant="rounded" height={56} aria-label="Reading the connections" />}
      {tree.status === 'error' && <ErrorBanner error={tree.error ?? 'The connections could not be read'} onRetry={() => void tree.reload()} />}
      {tree.status === 'ready' && usable.length === 0 && (
        <Alert severity="warning">
          There is no connection whose tables Knecta can list.{' '}
          <Link component={RouterLink} to="/connections" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
            Go to Connections
          </Link>
        </Alert>
      )}
      {tree.status === 'ready' &&
        usable.length > 0 &&
        answers.map((a) => (
          <SourceQuestion key={a.source.name} name={a.source.name === UNNAMED ? null : a.source.name} datasets={a.source.datasets} note={documentNote(a.source)} tall>
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
              <ConnectionField answer={a} usable={usable} onChange={(id) => onConnection(a.source, id)} disabled={disabled} />
              {a.connectionId && a.keeps ? (
                <Typography variant="body2" color="text.secondary">
                  {a.source.databases.length > 1 ? 'It keeps its databases.' : 'It uses the databases of the document, like the other source on this connection.'}
                </Typography>
              ) : (
                a.connectionId && <DatabaseField answer={a} connectionId={a.connectionId} tree={tree} onChange={(database) => onDatabase(a.source, database)} disabled={disabled} />
              )}
            </Box>
          </SourceQuestion>
        ))}
    </SourceQuestions>
  );
}
