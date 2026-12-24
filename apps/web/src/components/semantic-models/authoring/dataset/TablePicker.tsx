/**
 * "Add dataset from a table" (#623, mock 02): the tables and views of the
 * model's connection that no dataset uses yet. Read from the database
 * catalog, no AI call. Using one asks the API for its draft.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  IconButton,
  InputAdornment,
  Link,
  MenuItem,
  Radio,
  RadioGroup,
  TextField,
  Typography,
} from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import {
  ArrowBack as BackIcon,
  ChevronLeft as PreviousIcon,
  ChevronRight as NextIcon,
  Close as CloseIcon,
  InfoOutlined as InfoIcon,
  Search as SearchIcon,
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
import type { TableDraft } from './DatasetEditor';
import type { ModelSource } from './modelSource';

export interface TablePickerProps {
  modelId: string;
  source: ModelSource;
  /** "Use this table": the draft of the dataset the API makes from it. */
  onUse?: (draft: TableDraft) => void;
  /** Only choose a table ("Insert a table" of the query step, #672): nothing is asked of the API for it. */
  pick?: (table: AvailableTable) => void;
  onBack: () => void;
  onClose: () => void;
}

const SEARCH_DELAY_MS = 300;
const keyOf = (t: AvailableTable) => `${t.schema}.${t.table}`;
const COLUMNS = { xs: '44px minmax(0, 1fr)', sm: '44px minmax(0, 1fr) 110px 150px' };

export function TablePicker({ modelId, source, onUse, pick, onBack, onClose }: TablePickerProps) {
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
  const seq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setQuery((c) => (c.q === typed.trim() ? c : { q: typed.trim(), page: 1 })), SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [typed]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    setError(null);
    setPicked(null);
    setUseError(null);
    try {
      const answer = await listAvailableTables(modelId, { ...(schema ? { schema } : {}), ...(query.q ? { q: query.q } : {}), page: query.page });
      if (mine === seq.current) setData(answer);
    } catch (err) {
      if (mine === seq.current) setError(tablesErrorMessage(err));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [modelId, schema, query]);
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
      if (table) pick(table);
      return;
    }
    const mine = seq.current;
    setUsing(true);
    setUseError(null);
    try {
      const draft = await datasetFromTable(modelId, picked);
      if (mine === seq.current) onUse?.({ ...draft, table: picked });
    } catch (err) {
      if (mine === seq.current) setUseError(tablesErrorMessage(err));
    } finally {
      setUsing(false);
    }
  };

  const total = data?.total ?? 0;
  const first = (query.page - 1) * AVAILABLE_TABLES_PAGE_SIZE + 1;
  const last = Math.min(first - 1 + (data?.items.length ?? 0), total);
  const shownSchema = schema ?? data?.schema ?? '';
  const n = (v: number) => v.toLocaleString('en-US');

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
      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
        <Box aria-hidden sx={{ display: { xs: 'none', sm: 'grid' }, gridTemplateColumns: COLUMNS, gap: 1, px: 1, py: 1.25, bgcolor: 'action.hover' }}>
          <span />
          <Typography variant="caption">Table</Typography>
          <Typography variant="caption">Type</Typography>
          <Typography variant="caption" sx={{ textAlign: 'right', pr: 1 }}>
            Estimated rows
          </Typography>
        </Box>
        <RadioGroup aria-label="Tables that are not in the model" value={picked ?? ''} onChange={(e) => setPicked(e.target.value)} sx={{ flexWrap: 'nowrap' }}>
          {data.items.map((t) => {
            const key = keyOf(t);
            const on = picked === key;
            const known = typeof t.rowCountEstimate === 'number';
            const rows = known ? n(t.rowCountEstimate as number) : 'Not known';
            return (
              <Box
                component="label"
                key={key}
                sx={{
                  display: 'grid',
                  gridTemplateColumns: COLUMNS,
                  columnGap: 1,
                  alignItems: 'center',
                  px: 1,
                  py: 0.25,
                  minHeight: 48,
                  borderTop: 1,
                  borderColor: 'divider',
                  cursor: 'pointer',
                  ...(on ? { bgcolor: (th: Theme) => alpha(th.palette.primary.main, 0.14), boxShadow: (th: Theme) => `inset 3px 0 0 ${th.palette.primary.main}` } : { '&:hover': { bgcolor: 'action.hover' } }),
                }}
              >
                <Radio value={key} sx={{ width: 44, height: 44 }} />
                <Box sx={{ minWidth: 0, py: { xs: 0.75, sm: 0 } }}>
                  <Typography component="span" variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'anywhere' }}>
                    {t.table}
                  </Typography>
                  {isPhone && (
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {typeLabel(t.type)} · {known ? `about ${rows} rows` : 'rows not known'}
                    </Typography>
                  )}
                </Box>
                {!isPhone && (
                  <>
                    <Box>
                      <Chip size="small" variant="outlined" label={typeLabel(t.type)} />
                    </Box>
                    <Typography variant="body2" color={known ? 'text.primary' : 'text.secondary'} sx={{ textAlign: 'right', pr: 1, fontVariantNumeric: 'tabular-nums' }}>
                      {rows}
                    </Typography>
                  </>
                )}
              </Box>
            );
          })}
        </RadioGroup>
      </Box>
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
            {pick ? 'Insert a table' : 'Add dataset from a table'}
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
          <TextField
            fullWidth
            label="Search tables"
            placeholder="Table name..."
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            InputLabelProps={{ shrink: true }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }}
          />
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
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <Typography variant="body2" color="text.secondary">
                {n(first)}–{n(last)} of {n(total)}
              </Typography>
              <IconButton aria-label="Previous tables" disabled={query.page === 1} onClick={() => setQuery((c) => ({ ...c, page: c.page - 1 }))} sx={{ width: 44, height: 44 }}>
                <PreviousIcon />
              </IconButton>
              <IconButton aria-label="Next tables" disabled={last >= total} onClick={() => setQuery((c) => ({ ...c, page: c.page + 1 }))} sx={{ width: 44, height: 44 }}>
                <NextIcon />
              </IconButton>
            </Box>
          )}
        </Box>
      </DialogContent>
      <DialogActions sx={{ px: { xs: 2, sm: 3 }, py: 1.5, flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        <Typography variant="body2" color="text.secondary" sx={{ flex: { xs: '1 1 100%', sm: '1 1 240px' } }}>
          {pick ? 'Its full name goes into the query, where the cursor is.' : 'No AI call: the dataset is filled from the database catalog.'}
        </Typography>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!picked || using} startIcon={using ? <CircularProgress size={16} color="inherit" /> : undefined} onClick={() => void use()}>
          {pick ? 'Insert' : 'Use this table'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** `BASE TABLE`, `TABLE`, `VIEW`, `MATERIALIZED VIEW`... */
function typeLabel(type: string): string {
  return /view/i.test(type) ? 'View' : 'Table';
}
