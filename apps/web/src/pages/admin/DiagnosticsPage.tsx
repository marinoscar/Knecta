// `/admin/settings/diagnostics` (DIAG.6, #520): the answers of one ontology,
// with what happened on each (outcome, timing, cost, rating, signals), a
// download of one answer's diagnostics and an export of the filtered set.
// The list never holds a question. Needs `data_agent:diagnostics` (the card's
// gate in `ADMIN_SECTIONS`, which is what the API enforces).
//
// The ontology, the filters and the page live in the address, so a filtered
// list can be reloaded and shared.
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import ManageSearchOutlinedIcon from '@mui/icons-material/ManageSearchOutlined';
import TroubleshootOutlinedIcon from '@mui/icons-material/TroubleshootOutlined';
import { Alert, Box, Button, Chip, IconButton, MenuItem, Paper, Stack, TablePagination, TextField, Tooltip, Typography } from '@mui/material';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { formatLatency, formatStarted, formatUsdSmall } from '../../components/benchmarks/format';
import { DiagnosticsDownloadMenu } from '../../components/diagnostics/DiagnosticsDownloadMenu';
import { MODE_LABELS, OUTCOME_LABELS, SIGNAL_CODES, signalLabel } from '../../components/diagnostics/signals';
import { useDiagnosticsDownload } from '../../components/diagnostics/useDiagnosticsDownload';
import { usePermissions } from '../../hooks/usePermissions';
import { getOntologies, getUsers } from '../../services/api';
import {
  DIAGNOSTICS_EXPORT_MAX,
  downloadOntologyMessageDiagnostics,
  exportOntologyDiagnostics,
  getOntologyDiagnostics,
} from '../../services/diagnostics';
import type { Ontology } from '../../types';
import type {
  DiagnosticsFilters,
  DiagnosticsListResponse,
  DiagnosticsMode,
  DiagnosticsOutcome,
  DiagnosticsRating,
  DiagnosticsSummary,
} from '../../types/diagnostics';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, StatusChip, type Column } from '../../ui';
import { AdminSettingsPage } from './AdminSettingsPage';

export const DIAGNOSTICS_PATH = '/admin/settings/diagnostics';

const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 25;
const ROW_FORMATS = ['json', 'md'] as const;
const EXPORT_FORMATS = ['jsonl', 'md'] as const;
const FILTER_KEYS = ['from', 'to', 'outcome', 'mode', 'rating', 'signal'] as const;

/** The tone of an outcome, from the one status table (`StatusChip`). */
const OUTCOME_STATUS: Record<DiagnosticsOutcome, string> = {
  answer: 'completed',
  clarification: 'pending',
  cannot_answer: 'partial',
  error: 'failed',
  stopped: 'cancelled',
};

/** `write_request` -> "write request". */
const tierLabel = (tier: string): string => tier.replace(/_/g, ' ');

const RATING_LABELS: Record<DiagnosticsRating, string> = { up: 'Helpful', down: 'Not helpful' };

const isOneOf = <T extends string>(value: string | null, allowed: readonly T[]): value is T =>
  value !== null && (allowed as readonly string[]).includes(value);

/** The filters the address holds; an unknown value counts as absent. */
export function filtersFromParams(params: URLSearchParams): DiagnosticsFilters {
  const day = (key: string) => {
    const value = params.get(key);
    return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined;
  };
  const outcome = params.get('outcome');
  const mode = params.get('mode');
  const rating = params.get('rating');
  return {
    from: day('from'),
    to: day('to'),
    outcome: isOneOf(outcome, Object.keys(OUTCOME_LABELS) as DiagnosticsOutcome[]) ? outcome : undefined,
    mode: isOneOf(mode, Object.keys(MODE_LABELS) as DiagnosticsMode[]) ? mode : undefined,
    rating: isOneOf(rating, ['up', 'down'] as const) ? rating : undefined,
    signal: params.get('signal') || undefined,
  };
}

/** Who asked: the name or email when the viewer may read users, else the start of the id. */
function userLabel(userId: string, names: ReadonlyMap<string, string>): string {
  return names.get(userId) ?? `User ${userId.slice(0, 8)}`;
}

function when(row: DiagnosticsSummary): string {
  return formatStarted(row.createdAt) ?? '—';
}

function OutcomeChip({ row }: { row: DiagnosticsSummary }) {
  const label = OUTCOME_LABELS[row.outcome];
  return label ? <StatusChip status={OUTCOME_STATUS[row.outcome]} label={label} /> : <StatusChip status={row.outcome} />;
}

function RatingText({ row }: { row: DiagnosticsSummary }) {
  if (!row.rating && !row.reviewRequested) {
    return (
      <Typography variant="body2" color="text.secondary" component="span">
        Not rated
      </Typography>
    );
  }
  const parts = [row.rating ? RATING_LABELS[row.rating] : null, row.reviewRequested ? 'review asked' : null].filter(Boolean);
  return (
    <Typography variant="body2" component="span">
      {parts.join(' · ')}
    </Typography>
  );
}

function SignalChips({ signals }: { signals: readonly string[] }) {
  if (signals.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary" component="span">
        None
      </Typography>
    );
  }
  return (
    <Box component="ul" aria-label="Signals" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, p: 0, m: 0, listStyle: 'none', whiteSpace: 'normal' }}>
      {signals.map((code) => (
        <li key={code}>
          <Chip size="small" variant="outlined" label={signalLabel(code)} data-signal={code} />
        </li>
      ))}
    </Box>
  );
}

/** A table cell of two lines: the main value, and a quieter one under it. */
function TwoLines({ primary, secondary }: { primary: React.ReactNode; secondary: React.ReactNode }) {
  return (
    <>
      <Typography variant="body2" component="div">
        {primary}
      </Typography>
      <Typography variant="caption" color="text.secondary" component="div">
        {secondary}
      </Typography>
    </>
  );
}

/** Model calls and cost, the second line of the table's "Duration" cell. */
function callsAndCost(row: DiagnosticsSummary): string {
  const calls = row.llmCalls === null || row.llmCalls === undefined ? 'Calls not known' : `${row.llmCalls} ${row.llmCalls === 1 ? 'call' : 'calls'}`;
  return `${calls} · ${formatUsdSmall(row.costUsd) ?? 'Not known'}`;
}

/** Keeps a header's text for assistive technology without showing it. */
const VISUALLY_HIDDEN = { position: 'absolute', width: '1px', height: '1px', m: '-1px', p: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 } as const;

/** Below `md` a field is a touch target: at least 44 px tall. */
const TOUCH_FIELD = { '& .MuiInputBase-root': { minHeight: { xs: 44, md: 0 } } } as const;

/** One labelled fact on a phone card. */
function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        {label}
      </Typography>
      <Typography variant="body2" component="div" sx={{ overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </Box>
  );
}

export default function DiagnosticsPage() {
  const { hasPermission } = usePermissions();
  const canReadUsers = hasPermission('users:read');
  const [params, setParams] = useSearchParams();
  const ontologyId = params.get('ontology') ?? '';
  const filters = useMemo(() => filtersFromParams(params), [params]);
  const page = Math.max(1, Number(params.get('page')) || 1);
  const pageSizeParam = Number(params.get('pageSize'));
  const pageSize = PAGE_SIZES.includes(pageSizeParam) ? pageSizeParam : DEFAULT_PAGE_SIZE;
  const hasFilters = FILTER_KEYS.some((key) => Boolean(filters[key]));
  // The API refuses a range that ends before it starts; say so here instead of asking.
  const rangeError = filters.from && filters.to && filters.to < filters.from ? 'On or after the first day' : null;

  /** Change address values; anything but a page change goes back to the first page. */
  const setValues = useCallback(
    (values: Record<string, string | null>, keepPage = false) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (!keepPage) next.delete('page');
          for (const [key, value] of Object.entries(values)) {
            if (value) next.set(key, value);
            else next.delete(key);
          }
          return next;
        },
        { replace: true },
      );
    },
    [setParams],
  );

  // ─── Ontologies and people ────────────────────────────────────────────────
  const [ontologies, setOntologies] = useState<Ontology[] | null>(null);
  const [ontologiesError, setOntologiesError] = useState<string | null>(null);
  const [ontologiesAttempt, setOntologiesAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setOntologiesError(null);
    getOntologies({ pageSize: 100, sortBy: 'name', sortOrder: 'asc' })
      .then((res) => {
        // The answers of one that is being deleted go with it.
        if (!cancelled) setOntologies(res.items.filter((o) => o.status !== 'deleting'));
      })
      .catch((err) => {
        if (!cancelled) setOntologiesError(err instanceof Error && err.message ? err.message : 'Failed to load the ontologies');
      });
    return () => {
      cancelled = true;
    };
  }, [ontologiesAttempt]);

  const [userNames, setUserNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!canReadUsers) return;
    let cancelled = false;
    // Names are a convenience: without them the list shows the start of the id.
    getUsers({ pageSize: 100 })
      .then((res) => {
        if (!cancelled) setUserNames(new Map(res.items.map((u) => [u.id, u.displayName || u.providerDisplayName || u.email])));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [canReadUsers]);

  // ─── The list ─────────────────────────────────────────────────────────────
  const [list, setList] = useState<DiagnosticsListResponse | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!ontologyId || rangeError) {
      setList(null);
      setListError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setListError(null);
    getOntologyDiagnostics(ontologyId, { ...filters, page, pageSize })
      .then((res) => {
        if (cancelled) return;
        // A page past the end (an old link, or answers since deleted) goes back to the first page.
        if (page > 1 && res.items.length === 0 && res.total > 0) setValues({ page: null });
        else setList(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setList(null);
        setListError(err instanceof Error && err.message ? err.message : 'Failed to load the diagnostics');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ontologyId, filters, page, pageSize, rangeError, attempt, setValues]);
  // A new ontology starts from nothing; a new filter or page keeps the rows, dimmed.
  useEffect(() => setList(null), [ontologyId]);

  // ─── Downloads ────────────────────────────────────────────────────────────
  const { run, busy, feedback } = useDiagnosticsDownload();
  const [rowMenu, setRowMenu] = useState<{ anchor: HTMLElement; row: DiagnosticsSummary } | null>(null);
  const [exportAnchor, setExportAnchor] = useState<HTMLElement | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);

  const doExport = async (format: (typeof EXPORT_FORMATS)[number], level: 'shareable' | 'full') => {
    setExportNote(null);
    const file = await run(() => exportOntologyDiagnostics(ontologyId, filters, format, level));
    if (file?.truncated) {
      const count = file.count ?? DIAGNOSTICS_EXPORT_MAX;
      setExportNote(
        file.total !== null
          ? `Exported the newest ${count.toLocaleString()} of ${file.total.toLocaleString()} answers.`
          : `Exported the newest ${count.toLocaleString()} answers only.`,
      );
    }
  };

  const downloadButton = (row: DiagnosticsSummary) => {
    // Time and person: two answers of one minute still get different names.
    const label = `Download diagnostics, ${when(row)}, ${userLabel(row.userId, userNames)}`;
    return (
      <Tooltip title="Download diagnostics">
        <IconButton
          aria-label={label}
          aria-haspopup="menu"
          onClick={(e) => setRowMenu({ anchor: e.currentTarget, row })}
          disabled={busy}
          sx={{ width: 44, height: 44 }}
        >
          <FileDownloadOutlinedIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    );
  };

  // Sized to fit the admin content area at 1280 px and up without scrolling
  // sideways: related facts share a cell, and Signals takes the rest and wraps.
  const columns: Column<DiagnosticsSummary>[] = [
    {
      key: 'time',
      header: 'Time, asked by',
      render: (row) => (
        <TwoLines
          primary={when(row)}
          secondary={
            <Box component="span" sx={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: 200 }} title={row.userId}>
              {userLabel(row.userId, userNames)}
            </Box>
          }
        />
      ),
    },
    {
      key: 'mode',
      header: 'Mode',
      render: (row) => <TwoLines primary={MODE_LABELS[row.mode] ?? row.mode} secondary={row.tier ? `Tier: ${tierLabel(row.tier)}` : 'No tier'} />,
    },
    { key: 'outcome', header: 'Outcome', render: (row) => <OutcomeChip row={row} /> },
    {
      key: 'run',
      header: 'Duration',
      align: 'right',
      render: (row) => <TwoLines primary={formatLatency(row.durationMs) ?? '—'} secondary={callsAndCost(row)} />,
    },
    {
      key: 'rating',
      header: 'Rating',
      // Narrow enough that "review asked" goes on a second line.
      render: (row) => (
        <Box sx={{ whiteSpace: 'normal', width: 104 }}>
          <RatingText row={row} />
        </Box>
      ),
    },
    { key: 'signals', header: 'Signals', grow: true, render: (row) => <SignalChips signals={row.signals} /> },
    {
      key: 'actions',
      header: (
        <Box component="span" sx={VISUALLY_HIDDEN}>
          Download
        </Box>
      ),
      align: 'right',
      width: 56,
      render: downloadButton,
    },
  ];

  const renderCard = (row: DiagnosticsSummary) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
            {when(row)}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {userLabel(row.userId, userNames)} · {MODE_LABELS[row.mode] ?? row.mode}
          </Typography>
        </Box>
        {downloadButton(row)}
      </Stack>
      <Box sx={{ mt: 1 }}>
        <OutcomeChip row={row} />
      </Box>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1.5, mt: 1.5 }}>
        <Fact label="Duration">{formatLatency(row.durationMs) ?? '—'}</Fact>
        <Fact label="Model calls">{row.llmCalls ?? '—'}</Fact>
        <Fact label="Cost">{formatUsdSmall(row.costUsd) ?? 'Not known'}</Fact>
        <Fact label="Tier">{row.tier ? tierLabel(row.tier) : '—'}</Fact>
        <Fact label="Rating">
          <RatingText row={row} />
        </Fact>
      </Box>
      <Box sx={{ mt: 1.5 }}>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>
          Signals
        </Typography>
        <SignalChips signals={row.signals} />
      </Box>
    </Paper>
  );

  const select = (key: 'outcome' | 'mode' | 'rating' | 'signal', label: string, options: Array<[string, string]>) => (
    <TextField
      select
      size="small"
      label={label}
      value={filters[key] ?? ''}
      onChange={(e) => setValues({ [key]: e.target.value || null })}
      SelectProps={{ displayEmpty: true, SelectDisplayProps: { style: { minHeight: 28 } } }}
      InputLabelProps={{ shrink: true }}
      sx={TOUCH_FIELD}
      fullWidth
    >
      <MenuItem value="" sx={{ minHeight: 44 }}>
        Any
      </MenuItem>
      {options.map(([value, text]) => (
        <MenuItem key={value} value={value} sx={{ minHeight: 44 }}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );

  const dayField = (key: 'from' | 'to', label: string, error?: string | null) => (
    <TextField
      size="small"
      type="date"
      label={label}
      value={filters[key] ?? ''}
      onChange={(e) => setValues({ [key]: e.target.value || null })}
      InputLabelProps={{ shrink: true }}
      error={Boolean(error)}
      helperText={error ?? undefined}
      sx={TOUCH_FIELD}
      fullWidth
    />
  );

  const clearFilters = () => setValues(Object.fromEntries(FILTER_KEYS.map((key) => [key, null])));
  const selected = ontologies?.find((o) => o.id === ontologyId);
  const total = list?.total ?? 0;

  return (
    <AdminSettingsPage path={DIAGNOSTICS_PATH}>
      <ErrorBanner error={ontologiesError} onRetry={() => setOntologiesAttempt((n) => n + 1)} />

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ alignItems: { sm: 'flex-start' }, mb: 2 }}>
        <TextField
          select
          size="small"
          label="Ontology"
          value={ontologies?.some((o) => o.id === ontologyId) ? ontologyId : ''}
          onChange={(e) => setValues({ ontology: e.target.value || null })}
          disabled={!ontologies}
          helperText={ontologies && ontologies.length === 0 ? 'No ontology yet' : undefined}
          sx={{ width: { xs: '100%', sm: 360 }, ...TOUCH_FIELD }}
        >
          {(ontologies ?? []).map((o) => (
            <MenuItem key={o.id} value={o.id} sx={{ minHeight: 44 }}>
              {o.name}
            </MenuItem>
          ))}
        </TextField>
        <Box sx={{ flex: 1 }} />
        {ontologyId && (
          <Button
            variant="outlined"
            startIcon={<FileDownloadOutlinedIcon />}
            endIcon={<ArrowDropDownIcon />}
            aria-haspopup="menu"
            aria-expanded={exportAnchor ? 'true' : undefined}
            onClick={(e) => setExportAnchor(e.currentTarget)}
            disabled={busy || Boolean(rangeError) || (list !== null && total === 0)}
            sx={{ minHeight: 44, flexShrink: 0, width: { xs: '100%', sm: 'auto' } }}
          >
            Export
          </Button>
        )}
      </Stack>

      {ontologyId && (
        <Box
          component="section"
          aria-label="Filters"
          sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(6, minmax(0, 1fr))' }, gap: 2, mb: 2 }}
        >
          {dayField('from', 'From')}
          {dayField('to', 'To', rangeError)}
          {select('outcome', 'Outcome', Object.entries(OUTCOME_LABELS))}
          {select('mode', 'Mode', Object.entries(MODE_LABELS))}
          {select('rating', 'Rating', Object.entries(RATING_LABELS))}
          {select('signal', 'Signal', SIGNAL_CODES.map((code) => [code, signalLabel(code)]))}
        </Box>
      )}

      {exportNote && (
        <Alert severity="info" onClose={() => setExportNote(null)} sx={{ mb: 2 }}>
          {exportNote}
        </Alert>
      )}

      {!ontologyId ? (
        <EmptyState
          Icon={TroubleshootOutlinedIcon}
          title="Choose an ontology"
          body="The answers the Data Agent gave on it are listed here, with what happened on each. Questions are never shown."
        />
      ) : (
        <>
          <ErrorBanner error={listError} onRetry={() => setAttempt((n) => n + 1)} />
          {loading && !list ? (
            <ListSkeleton rows={6} />
          ) : list && list.items.length === 0 ? (
            hasFilters ? (
              <EmptyState
                Icon={ManageSearchOutlinedIcon}
                title="No answers match"
                body="Change or clear the filters."
                action={{ key: 'clear', label: 'Clear filters', onClick: clearFilters }}
              />
            ) : (
              <EmptyState
                Icon={TroubleshootOutlinedIcon}
                title="No answers yet"
                body={`Nobody has asked the Data Agent about ${selected?.name ?? 'this ontology'} yet.`}
              />
            )
          ) : list ? (
            // Tighter cells below `xl`, so that every column fits beside the admin rail at 1280 px.
            <Box sx={{ opacity: loading ? 0.6 : 1, '& .MuiTableCell-root': { px: { md: 1, xl: 2 } } }} aria-busy={loading}>
              <ResponsiveList
                items={list.items}
                columns={columns}
                renderCard={renderCard}
                getKey={(row) => row.messageId}
                getLabel={(row) => `Answer of ${when(row)}`}
                aria-label="Answers"
                footer={
                  <TablePagination
                    component="div"
                    count={list.total}
                    page={Math.min(page - 1, Math.max(0, Math.ceil(list.total / pageSize) - 1))}
                    onPageChange={(_, next) => setValues({ page: next > 0 ? String(next + 1) : null }, true)}
                    rowsPerPage={pageSize}
                    onRowsPerPageChange={(e) => setValues({ pageSize: e.target.value === String(DEFAULT_PAGE_SIZE) ? null : e.target.value })}
                    rowsPerPageOptions={PAGE_SIZES}
                    labelRowsPerPage="Rows"
                  />
                }
              />
            </Box>
          ) : null}
        </>
      )}

      <DiagnosticsDownloadMenu
        id="diagnostics-row-menu"
        anchorEl={rowMenu?.anchor ?? null}
        open={Boolean(rowMenu)}
        onClose={() => setRowMenu(null)}
        formats={ROW_FORMATS}
        onDownload={(format, level) => {
          const row = rowMenu?.row;
          if (row) void run(() => downloadOntologyMessageDiagnostics(ontologyId, row.messageId, format, level));
        }}
      />
      <DiagnosticsDownloadMenu
        id="diagnostics-export-menu"
        anchorEl={exportAnchor}
        open={Boolean(exportAnchor)}
        onClose={() => setExportAnchor(null)}
        formats={EXPORT_FORMATS}
        onDownload={(format, level) => void doExport(format, level)}
      />
      {feedback}
    </AdminSettingsPage>
  );
}
