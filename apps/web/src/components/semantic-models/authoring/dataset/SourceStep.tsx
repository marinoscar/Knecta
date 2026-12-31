/**
 * "Add dataset", the connection (#647): one the model already uses, or, for
 * who may read connections, another one with its database. Another connection
 * becomes one of the model's when the dataset is saved, not before.
 *
 * #1324: the same step asks which connection a query reads (`forQuery`). A
 * query names its database itself, so a source of a whole connection is
 * chosen without one, and its connection is not offered as another one.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, IconButton, Link, MenuItem, Radio, RadioGroup, Skeleton, TextField, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { ArrowBack as BackIcon, Close as CloseIcon } from '@mui/icons-material';
import { dbTypeLabel } from '../../../../services/catalog';
import type { SemanticModelSource } from '../../../../types';
import { ErrorBanner, useBreakpoint } from '../../../../ui';
import { severalSources } from '../../modelSources';
import { useCatalogTree, type CatalogTree } from '../../wizard/useCatalogTree';
import { modelSourceOfEntry, type ModelSource } from './modelSource';

export interface SourceStepProps {
  /** Why the table is added (OSL.3). */
  notice?: ReactNode;
  sources: readonly SemanticModelSource[];
  /** `connections:read`: offers another connection. */
  canReadConnections: boolean;
  /** What was chosen before, when the person comes back. */
  chosen: ModelSource | null;
  /** The dataset is made from a query. */
  forQuery?: boolean;
  onContinue: (source: ModelSource) => void;
  onBack: () => void;
  onClose: () => void;
}

const OTHER = 'other';
/** A key of the model is a slug, so this cannot be taken for `OTHER`. */
const own = (key: string) => `own:${key}`;

interface Place {
  connectionId: string;
  connectionName: string;
  dbType?: string;
  database: string;
}

const NOWHERE: Place = { connectionId: '', connectionName: '', database: '' };

export function SourceStep(props: SourceStepProps) {
  // The connections and databases are read only for who may read them
  return props.canReadConnections ? <WithCatalog {...props} /> : <SourceDialog {...props} tree={null} />;
}

function WithCatalog(props: SourceStepProps) {
  return <SourceDialog {...props} tree={useCatalogTree()} />;
}

function SourceDialog({ notice, sources, chosen, forQuery = false, onContinue, onBack, onClose, tree }: SourceStepProps & { tree: CatalogTree | null }) {
  const { isPhone } = useBreakpoint();
  const before = chosen?.choice;
  const [value, setValue] = useState(() => {
    const source = before && 'connectionId' in before ? sources.find((s) => s.connectionId === before.connectionId && !s.databaseName) : before && sources.find((s) => s.key === before.sourceKey);
    if (source) return own(source.key);
    return before || sources.length === 0 ? OTHER : own(sources[0].key);
  });
  const [other, setOther] = useState<Place>(() =>
    chosen && before && 'connectionId' in before ? { connectionId: before.connectionId, connectionName: chosen.connectionName, dbType: chosen.dbType, database: before.database } : NOWHERE,
  );
  const picked = sources.find((s) => own(s.key) === value);
  /** The source covers every database of its connection, and a table is in one of them. */
  const asksDatabase = (source: SemanticModelSource) => !source.databaseName && !forQuery;

  let ready: ModelSource | null = null;
  if (picked) {
    // A source of a whole connection: which of its databases is part of the choice
    if (!asksDatabase(picked) || !tree) ready = modelSourceOfEntry({ sourceKey: picked.key }, sources);
    else if (other.connectionId === picked.connectionId && other.database) ready = placeOf(other);
  } else if (other.connectionId && other.database) ready = placeOf(other);

  const choose = (next: string) => {
    setValue(next);
    const source = sources.find((s) => own(s.key) === next);
    setOther(source && asksDatabase(source) ? { connectionId: source.connectionId, connectionName: source.connectionName, dbType: source.dbType, database: '' } : NOWHERE);
  };
  // The first source may be one of a whole connection: its databases are asked for at once
  useEffect(() => {
    if (picked && !picked.databaseName && !forQuery && other.connectionId !== picked.connectionId) setOther({ connectionId: picked.connectionId, connectionName: picked.connectionName, dbType: picked.dbType, database: '' });
  }, [picked, forQuery, other.connectionId]);

  const databases = tree && other.connectionId ? <DatabaseField key={other.connectionId} tree={tree} connectionId={other.connectionId} value={other.database} onChange={(database) => setOther((o) => ({ ...o, database }))} /> : null;

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="source-step-title">
      <Box component="header" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: { xs: 2, sm: 3 }, pt: { xs: 1, sm: 2 }, pb: 1.5 }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Link component="button" type="button" underline="hover" onClick={onBack} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minHeight: 44, typography: 'body2' }}>
            <BackIcon fontSize="small" aria-hidden />
            Back
          </Link>
          <Typography id="source-step-title" component="h2" variant="h6">
            {forQuery ? 'Which connection does the query read?' : 'Which connection is the table on?'}
          </Typography>
        </Box>
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <DialogContent dividers>
        {notice && <Box sx={{ mb: 2 }}>{notice}</Box>}
        <RadioGroup aria-label="Connection" value={value} onChange={(e) => choose(e.target.value)} sx={{ gap: 1.5, flexWrap: 'nowrap' }}>
          {sources.map((s) => (
            <Option key={s.key} value={own(s.key)} on={value === own(s.key)} title={s.connectionName} text={`${dbTypeLabel(s.dbType)} · ${s.databaseName ? `database ${s.databaseName}` : 'all databases'}`}>
              {asksDatabase(s) && value === own(s.key) && databases}
            </Option>
          ))}
          {tree && (
            <Option value={OTHER} on={value === OTHER} title="Another connection" text={severalSources(sources) ? 'One this model does not use yet.' : 'One this model does not use yet. The model then reads several connections.'}>
              {value === OTHER && (
                <>
                  <ConnectionField
                    tree={tree}
                    value={other.connectionId}
                    // The model reads every database of these already: such a query is one of its source
                    without={forQuery ? sources.filter((s) => !s.databaseName).map((s) => s.connectionId) : []}
                    onChange={(c) => setOther({ connectionId: c.id, connectionName: c.name, dbType: c.dbType, database: '' })}
                  />
                  {databases}
                </>
              )}
            </Option>
          )}
        </RadioGroup>
        {value === OTHER && (
          <Alert severity="info" sx={{ mt: 2 }}>
            The connection joins the model when you save the table.
          </Alert>
        )}
        {forQuery && picked && severalSources(sources) && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            To read more than one connection of this model, add the others in the next step.
          </Typography>
        )}
      </DialogContent>
      <DialogActions sx={{ px: { xs: 2, sm: 3 }, py: 1.5, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!ready} onClick={() => ready && onContinue(ready)}>
          Continue
        </Button>
      </DialogActions>
    </Dialog>
  );
}

const placeOf = ({ connectionId, connectionName, dbType, database }: Place): ModelSource => ({ connectionId, connectionName, databaseName: database, ...(dbType ? { dbType } : {}), choice: { connectionId, database } });

function Option({ value, on, title, text, children }: { value: string; on: boolean; title: string; text: string; children?: React.ReactNode }) {
  return (
    <Box sx={{ border: 1, borderRadius: 1, borderColor: on ? 'primary.main' : 'divider', bgcolor: on ? (t: Theme) => alpha(t.palette.primary.main, 0.12) : undefined, minWidth: 0 }}>
      <Box component="label" sx={{ display: 'flex', gap: 1, alignItems: 'center', px: 2, py: 1, cursor: 'pointer' }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Typography component="span" variant="subtitle1" sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>
            {title}
          </Typography>
          <Typography component="span" variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {text}
          </Typography>
        </Box>
        <Radio value={value} sx={{ width: 44, height: 44, mr: -1 }} />
      </Box>
      {children && <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, px: 2, pt: 1, pb: 2 }}>{children}</Box>}
    </Box>
  );
}

function ConnectionField({ tree, value, without, onChange }: { tree: CatalogTree; value: string; without: string[]; onChange: (connection: CatalogTree['connections'][number]) => void }) {
  if (tree.status === 'error') return <ErrorBanner error={tree.error ?? 'The connections could not be read'} onRetry={() => void tree.reload()} />;
  if (tree.status === 'loading') return <Skeleton variant="rounded" height={56} aria-label="Reading the connections" />;
  const usable = tree.connections.filter((c) => c.capabilities.discovery && !without.includes(c.id));
  if (usable.length === 0) return <Typography variant="body2">There is no {without.length > 0 ? 'other ' : ''}connection whose tables Knecta can list.</Typography>;
  return (
    <TextField
      select
      fullWidth
      label="Connection"
      value={usable.some((c) => c.id === value) ? value : ''}
      onChange={(e) => {
        const connection = usable.find((c) => c.id === e.target.value);
        if (connection) onChange(connection);
      }}
    >
      {usable.map((c) => (
        <MenuItem key={c.id} value={c.id} sx={{ minHeight: 44, whiteSpace: 'normal' }}>
          {c.name} · {dbTypeLabel(c.dbType)}
        </MenuItem>
      ))}
    </TextField>
  );
}

function DatabaseField({ tree, connectionId, value, onChange }: { tree: CatalogTree; connectionId: string; value: string; onChange: (database: string) => void }) {
  const { open } = tree;
  useEffect(() => open(connectionId), [open, connectionId]);
  const level = tree.databases[connectionId];
  // Nothing to choose between, or the database the connection is set to
  const first = level?.status === 'ready' ? (level.items.length === 1 ? level.items[0] : level.items.find((d) => d.default))?.name : undefined;
  useEffect(() => {
    if (!value && first) onChange(first);
    // `onChange` is new on every render of the step
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, first]);
  if (!level || level.status === 'loading') return <Skeleton variant="rounded" height={56} aria-label="Reading the databases" />;
  if (level.status === 'error') return <ErrorBanner error={level.message} onRetry={() => tree.retry(connectionId)} />;
  if (level.items.length === 0) return <Typography variant="body2">The connection shows no database. Check what its user may read.</Typography>;
  return (
    <TextField select fullWidth label="Database" value={level.items.some((d) => d.name === value) ? value : ''} onChange={(e) => onChange(e.target.value)} sx={{ '& .MuiSelect-select': { fontFamily: 'monospace' } }}>
      {level.items.map(({ name }) => (
        <MenuItem key={name} value={name} sx={{ minHeight: 44, fontFamily: 'monospace' }}>
          {name}
        </MenuItem>
      ))}
    </TextField>
  );
}
