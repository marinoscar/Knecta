/**
 * "Add dataset from a table" (#623, mock 02): the tables and views of the
 * model's connection that no dataset uses yet. Read from the database
 * catalog, no AI call. Using one asks the API for its draft. Built of the
 * same parts as the wizard's table step (`../../tables`).
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  IconButton,
  Link,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import {
  ArrowBack as BackIcon,
  Close as CloseIcon,
  InfoOutlined as InfoIcon,
} from '@mui/icons-material';
import {
  AVAILABLE_TABLES_PAGE_SIZE,
  datasetFromTable,
  listAvailableTables,
  tablesErrorMessage,
  type AvailableTable,
  type AvailableTables,
} from '../../../../services/semanticModelAuthoring';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../../ui';
import { ColumnPreviewDrawer, TableList, TablePager, TableSearchField, useDebounced } from '../../tables';
import type { TableDraft } from './DatasetEditor';
import type { ModelSource, TablePlace } from './modelSource';

export interface TablePickerProps {
  /** Why the table is added (OSL.3). */
  notice?: ReactNode;
  modelId: string;
  source: ModelSource;
  /** "Use this table": the draft of the dataset the API makes from it. */
  onUse?: (draft: TableDraft) => void;
  /** Only choose a table ("Insert a table" of the query step, #672): nothing is asked of the API for it. `place` is where the list was read (#676). */
  pick?: (table: AvailableTable, place: TablePlace) => void;
  onBack: () => void;
  onClose: () => void;
}

const keyOf = (t: AvailableTable) => `${t.schema}.${t.table}`;

export function TablePicker({ notice, modelId, source, onUse, pick, onBack, onClose }: TablePickerProps) {
  const { isPhone } = useBreakpoint();
  const [schema, setSchema] = useState<string | undefined>(undefined);
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState({ q: '', page: 1 });
  const [data, setData] = useState<AvailableTables | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [using, setUsing] = useState(false);
  const [useError, setUseError] = useState<string | null>(null);
  const [previewed, setPreviewed] = useState<AvailableTable | null>(null);
  const seq = useRef(0);

  const q = useDebounced(typed.trim());
  useEffect(() => setQuery((c) => (c.q === q ? c : { q, page: 1 })), [q]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    setPicked(null);
    setUseError(null);
    try {
      const answer = await listAvailableTables(modelId, { ...source.choice, ...(schema ? { schema } : {}), ...(query.q ? { q: query.q } : {}), page: query.page });
      if (mine === seq.current) setData(answer);
    } catch (err) {
      if (mine === seq.current) setError(tablesErrorMessage(err));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [modelId, source.choice, schema, query]);
  useEffect(() => {
    void load();
    return () => {
      seq.current += 1;
    };
  }, [load]);

  const use = async () => {
    if (!picked) return;
    if (pick) {
      const table = data?.items.find((t) => keyOf(t) === picked);
      if (table) pick(table, { database: data?.database, databaseFixed: data?.databaseFixed });
      return;
    }
    const mine = seq.current;
    setUsing(true);
    setUseError(null);
    try {
      const draft = await datasetFromTable(modelId, picked, source.choice);
      if (mine === seq.current) onUse?.({ ...draft, table: picked });
    } catch (err) {
      if (mine === seq.current) setUseError(tablesErrorMessage(err));
    } finally {
      setUsing(false);
    }
  };

  const total = data?.total ?? 0;
  const shownSchema = schema ?? data?.schema ?? '';

  let list;
  if (error) list = <ErrorBanner error={error} onRetry={() => void load()} />;
  else if (loading || !data) list = <ListSkeleton rows={6} />;
  else if (data.items.length === 0)
    list = (
      <Typography variant="body2" role="status" sx={{ border: 1, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 1, p: 2 }}>
        {query.q
          ? 'No table that is not in the model has this name in the schema.'
          : data.schema === null
            ? 'The connection shows no schema. Check what its database user may read.'
            : 'Every table of this schema is already in the model.'}
      </Typography>
    );
  else
    list = (
      <TableList
        label="Tables that are not in the model"
        cards={isPhone}
        items={data.items.map((t) => ({ key: keyOf(t), name: t.table, type: typeLabel(t.type), rows: t.rowCountEstimate }))}
        isSelected={(key) => key === picked}
        onToggle={setPicked}
        onPreview={(key) => setPreviewed(data.items.find((t) => keyOf(t) === key) ?? null)}
      />
    );

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="table-picker-title">
      <Box component="header" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: { xs: 2, sm: 3 }, pt: { xs: 1, sm: 2 }, pb: 1.5 }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Link component="button" type="button" underline="hover" onClick={onBack} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, minHeight: 44, typography: 'body2' }}>
            <BackIcon fontSize="small" aria-hidden />
            Back
          </Link>
          <Typography id="table-picker-title" component="h2" variant="h6">
            {pick ? 'Insert a table' : 'Add a table from the database'}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            Connection {source.connectionName} · database{' '}
            <Box component="span" sx={{ fontFamily: 'monospace' }}>
              {source.databaseName}
            </Box>
          </Typography>
        </Box>
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {notice}
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 2, pt: 0.5 }}>
          <TextField
            select
            label="Schema"
            value={data?.schemas.some((s) => s.name === shownSchema) ? shownSchema : ''}
            onChange={(e) => {
              setSchema(e.target.value);
              setQuery((c) => ({ ...c, page: 1 }));
            }}
            disabled={!data || data.schemas.length === 0}
            InputLabelProps={{ shrink: true }}
            sx={{ minWidth: { sm: 240 }, '& .MuiSelect-select': { fontFamily: 'monospace' } }}
          >
            {(data?.schemas ?? []).map((s) => (
              <MenuItem key={s.name} value={s.name} sx={{ fontFamily: 'monospace', minHeight: 44 }}>
                {s.name}
              </MenuItem>
            ))}
          </TextField>
          <TableSearchField value={typed} onChange={setTyped} />
        </Box>
        {useError && (
          <Alert severity="error" role="alert">
            {useError}
          </Alert>
        )}
        {list}
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ display: 'flex', gap: 1, alignItems: 'center', flex: '1 1 260px' }}>
            <InfoIcon fontSize="small" aria-hidden />
            Tables already in the model are not listed.
          </Typography>
          {!loading && !error && total > 0 && (
            <TablePager page={query.page} pageSize={AVAILABLE_TABLES_PAGE_SIZE} total={total} shown={data?.items.length ?? 0} onPage={(page) => setQuery((c) => ({ ...c, page }))} />
          )}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: { xs: 2, sm: 3 }, py: 1.5, flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        <Typography variant="body2" color="text.secondary" sx={{ flex: { xs: '1 1 100%', sm: '1 1 240px' } }}>
          {pick ? 'Its full name goes into the query, where the cursor is.' : 'No AI call: the table is filled from the database catalog.'}
        </Typography>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!picked || using} startIcon={using ? <CircularProgress size={16} color="inherit" /> : undefined} onClick={() => void use()}>
          {pick ? 'Insert' : 'Use this table'}
        </Button>
      </DialogActions>
      <ColumnPreviewDrawer
        table={previewed && { connectionId: source.connectionId, connectionName: source.connectionName, database: source.databaseName, schema: previewed.schema, table: previewed.table }}
        onClose={() => setPreviewed(null)}
        action={{
          label: 'Choose this table',
          disabled: previewed !== null && keyOf(previewed) === picked,
          onClick: () => {
            if (previewed) setPicked(keyOf(previewed));
            setPreviewed(null);
          },
        }}
      />
    </Dialog>
  );
}

/** `BASE TABLE`, `TABLE`, `VIEW`, `MATERIALIZED VIEW`... */
function typeLabel(type: string): string {
  return /view/i.test(type) ? 'View' : 'Table';
}
