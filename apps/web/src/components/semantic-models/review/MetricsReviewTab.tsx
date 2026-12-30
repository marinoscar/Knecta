/**
 * The Metrics tab of a semantic model (SMQ.11, mock 1): every metric of every
 * scope (model and dataset) with the question it answers, its evidence and a
 * status. Filters with live counts (All, Needs review, Rejected by checks,
 * Accepted; kept in the address) and a search by name or question; one page of
 * 50 at a time from `GET /elements?kind=metric`. Selecting a metric opens its panel beside the
 * list (from `lg` up) or in a drawer (full screen on a phone).
 *
 * Writes (`semantic_models:write` only) send `If-Match` with the model
 * version: Accept and Reject one metric, "Accept all that passed" and
 * "Delete rejected" (each behind `useConfirm` with the count), "Add metric"
 * and Edit (`authoring/MetricEditor`, #625; View YAML opens it on its YAML
 * tab, read-only without write permission), and
 * "Check again" (#563, `POST /elements/:id/recheck`), which updates the
 * formula, the evidence and the status in place.
 * A 409 for a stale version says so and offers Reload.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Card,
  CardActionArea,
  CardContent,
  Drawer,
  InputAdornment,
  Pagination,
  Paper,
  Snackbar,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { Add as AddIcon, Search as SearchIcon, Functions as MetricIcon } from '@mui/icons-material';
import { ElementHistoryLink } from '../../history/ElementHistoryLink';
import {
  bulkElements,
  isStaleVersion,
  listElements,
  recheckElement,
  reviewElement,
  writeErrorMessage,
  STALE_VERSION_MESSAGE,
  type ElementCounts,
  type ElementPage,
  type ElementQuery,
  type ModelElement,
  type ReviewStatus,
} from '../../../services/semanticModelElements';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useBreakpoint, useConfirm, type Column } from '../../../ui';
import { WarehouseAction, blocksMetric, useWarehouseAccess } from '../../access/WarehouseAccess';
import { CodeText, decisionMessage, ReviewStatusChip } from './ReviewParts';
import { ProposalChip, ProposalNotice } from '../regeneration/ProposalCompare';
import { MetricPanel, metricScope } from './MetricPanel';
import { MetricEditor } from '../authoring/MetricEditor';
import type { SaveOutcome } from '../authoring/saveSequence';
import type { StoredElement } from '../authoring/storedElement';
import type { EditorTab } from '../authoring/useElementEditor';
import { findMetric } from './metricDocument';
import { metricEvidenceText, recheckMessage } from './metricEvidence';
import { NamesOnlyFilter, SortSelect, SourceLine } from './ReviewOrderControls';
import { useContextPartNames } from './useContextPartNames';
import { useAddressFilter, type AddressFilter } from './useAddressFilter';
import { useReviewOrder } from './useReviewOrder';
import { useElementLink } from './useElementLink';

export type MetricFilter = 'all' | 'needs_review' | 'rejected_by_checks' | 'accepted';

/** `address`: how a link names the filter, `?status=needs_review`. */
const FILTERS: (AddressFilter<MetricFilter> & { label: string; query: Partial<ElementQuery>; count: (c: ElementCounts) => number })[] = [
  { value: 'all', label: 'All', query: {}, count: (c) => c.total },
  { value: 'needs_review', label: 'Needs review', address: { status: ['needs_review'] }, query: { status: 'needs_review' }, count: (c) => c.needs_review },
  { value: 'rejected_by_checks', label: 'Rejected by checks', address: { check: ['failed'] }, query: { check: 'failed' }, count: (c) => c.checks.failed },
  { value: 'accepted', label: 'Accepted', address: { status: ['accepted'] }, query: { status: 'accepted' }, count: (c) => c.accepted },
];

/** Search waits this long after the last keystroke. */
const SEARCH_DELAY_MS = 300;
/** Width of the panel beside the list (from `lg`) and of the drawer (`sm` to `lg`). */
const PANEL_WIDTH = 420;

export interface MetricsReviewTabProps {
  modelId: string;
  /** The stored Ossie document (Edit and View YAML read the metric from it). */
  document: Record<string, unknown> | null;
  /** The version every write sends as `If-Match`. */
  modelVersion: number;
  /** Metric counts of `GET /elements/summary`; null while loading. */
  counts: ElementCounts | null;
  canWrite: boolean;
  /** After a write: reload the model and the summary. */
  onChanged: () => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function MetricsReviewTab({ modelId, document, modelVersion, counts, canWrite, onChanged, onReload }: MetricsReviewTabProps) {
  const warehouse = useWarehouseAccess();
  const { isPhone, isDesktop } = useBreakpoint();
  /** The panel fits beside the list; below, it is a drawer, as in the Datasets tab. */
  const isWide = !useMediaQuery(useTheme().breakpoints.down('lg'));
  const confirm = useConfirm();
  const panelHeadingId = useId();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useAddressFilter(FILTERS, () => setPage(1));
  const [data, setData] = useState<ElementPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<ModelElement | null>(null);
  const [busy, setBusy] = useState(false);
  /** The id of the metric whose checks are running again. */
  const [recheckingId, setRecheckingId] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<{ message: string; stale: boolean } | null>(null);
  const [toast, setToast] = useState<{ text: string; severity: 'success' | 'info' | 'warning' } | null>(null);
  /** The open editor: a stored metric with its fragment, or a new one. */
  const [editor, setEditor] = useState<{ opened: StoredElement | null; tab: EditorTab } | null>(null);
  const order = useReviewOrder(useCallback(() => setPage(1), []));
  const partNames = useContextPartNames(modelId, useMemo(() => (data?.items ?? []).flatMap((i) => i.provenance ?? []), [data]));
  const request = useRef(0);

  useElementLink({ modelId, kind: 'metric', onFound: setSelected, onMissing: (text) => setToast({ text, severity: 'info' }) });

  // Search after a pause; a new search starts at page 1
  useEffect(() => {
    if (search.trim() === q) return; // nothing new to search: the page stays
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [search, q]);

  const query = useMemo<ElementQuery>(
    () => ({ kind: 'metric', ...FILTERS.find((f) => f.value === filter)!.query, ...(q.length > 0 ? { q } : {}), ...order.query, page }),
    [filter, q, order.query, page],
  );

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setLoadError(null);
    listElements(modelId, query)
      .then((result) => {
        if (id !== request.current) return; // a newer request answers instead
        setData(result);
        // Keep the open panel on the fresh copy of its metric
        setSelected((s) => (s ? result.items.find((i) => i.id === s.id) ?? s : s));
      })
      .catch((err) => {
        if (id === request.current) setLoadError(err instanceof Error ? err.message : 'The metrics could not be loaded');
      })
      .finally(() => {
        if (id === request.current) setLoading(false);
      });
  }, [modelId, query, reloadKey, modelVersion]);

  const afterWrite = useCallback(
    (message: string, severity: 'success' | 'warning' = 'success') => {
      setToast({ text: message, severity });
      setWriteError(null);
      setReloadKey((k) => k + 1);
      onChanged();
    },
    [onChanged],
  );

  const editorSaved = (outcome: SaveOutcome) => {
    setEditor(null);
    setSelected(outcome.element);
    afterWrite(outcome.message, outcome.complete ? 'success' : 'warning');
  };

  const openEditor = (element: ModelElement, tab: EditorTab) => {
    const fragment = findMetric(document, element.key);
    if (fragment) setEditor({ opened: { element, fragment }, tab });
    // The list is newer than the loaded document: a blank editor would replace the metric with nothing
    else setWriteError({ message: STALE_VERSION_MESSAGE, stale: true });
  };

  const failWrite = (err: unknown) => setWriteError({ message: writeErrorMessage(err), stale: isStaleVersion(err) });

  const decide = async (metric: ModelElement, status: ReviewStatus) => {
    setBusy(true);
    try {
      await reviewElement(modelId, metric.id, status, modelVersion);
      setSelected((s) => (s && s.id === metric.id ? { ...s, reviewStatus: status, inModel: status === 'rejected' ? false : true } : s));
      afterWrite(decisionMessage(metric.name, status));
    } catch (err) {
      failWrite(err);
    } finally {
      setBusy(false);
    }
  };

  const recheck = async (metric: ModelElement) => {
    setRecheckingId(metric.id);
    try {
      const { element } = await recheckElement(modelId, metric.id, modelVersion);
      // In place at once; then the filtered list, the counts and the model version follow
      setSelected((s) => (s && s.id === element.id ? element : s));
      setData((d) => (d ? { ...d, items: d.items.map((i) => (i.id === element.id ? element : i)) } : d));
      setToast(recheckMessage(metric, element));
      setWriteError(null);
      setReloadKey((k) => k + 1);
      onChanged();
    } catch (err) {
      failWrite(err);
    } finally {
      setRecheckingId(null);
    }
  };

  const acceptAllPassed = async () => {
    setBusy(true);
    try {
      // The count comes from the API: metrics waiting for review whose checks passed
      const waiting = await listElements(modelId, { kind: 'metric', status: 'needs_review', check: 'passed', pageSize: 1 });
      if (waiting.total === 0) {
        setToast({ text: 'No metric that passed its checks is waiting for review', severity: 'info' });
        return;
      }
      const ok = await confirm({
        title: 'Accept all that passed',
        body: `Accept ${plural(waiting.total, 'metric', 'metrics')} that passed every check and wait for review? Metrics that failed a check are not touched.`,
        confirmLabel: `Accept ${waiting.total.toLocaleString('en-US')}`,
      });
      if (!ok) return;
      const result = await bulkElements(modelId, { action: 'accept', kind: 'metric', filter: { status: 'needs_review' } }, modelVersion);
      afterWrite(`${plural(result.changed ?? 0, 'metric', 'metrics')} accepted`);
    } catch (err) {
      failWrite(err);
    } finally {
      setBusy(false);
    }
  };

  const deleteRejected = async () => {
    const n = counts?.rejected ?? 0;
    if (n === 0) return;
    const ok = await confirm({
      title: 'Delete rejected metrics',
      body: `Delete ${plural(n, 'rejected metric', 'rejected metrics')} for good? They are not in the model, so the model does not change; you can no longer restore them.`,
      confirmLabel: `Delete ${n.toLocaleString('en-US')}`,
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    try {
      const result = await bulkElements(modelId, { action: 'delete_rejected', kind: 'metric' }, modelVersion);
      if (selected && selected.reviewStatus === 'rejected') setSelected(null);
      afterWrite(`${plural(result.deleted ?? 0, 'rejected metric', 'rejected metrics')} deleted`);
    } catch (err) {
      failWrite(err);
    } finally {
      setBusy(false);
    }
  };

  // Beside the panel the table is too narrow for the question, which the panel shows itself
  const beside = isWide && selected !== null;
  const allColumns: Column<ModelElement>[] = [
    {
      key: 'metric',
      header: 'Metric',
      width: '24%',
      render: (m) => (
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 500, color: 'primary.main', overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
            {m.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {metricScope(m)}
          </Typography>
        </Box>
      ),
    },
    {
      key: 'question',
      header: 'Question it answers',
      grow: true,
      render: (m) => (
        <Typography variant="body2" color={m.summary.question ? 'text.primary' : 'text.secondary'}>
          {m.summary.question ?? 'No business question given'}
        </Typography>
      ),
    },
    {
      key: 'evidence',
      header: 'Evidence',
      width: '28%',
      render: (m) => (
        <>
          <Typography variant="body2" sx={{ whiteSpace: 'normal', color: m.checkStatus === 'failed' ? 'error.main' : 'text.secondary' }}>
            {metricEvidenceText(m)}
          </Typography>
          <SourceLine element={m} names={partNames} />
        </>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: 170,
      render: (m) => (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 }}>
          <ReviewStatusChip reviewStatus={m.reviewStatus} checkStatus={m.checkStatus} />
          {m.regeneratedProposal && <ProposalChip />}
        </Box>
      ),
    },
  ];
  const columns = beside ? allColumns.filter((c) => c.key !== 'question').map((c) => (c.key === 'metric' ? { ...c, width: '34%' } : c)) : allColumns;

  const renderCard = (m: ModelElement) => (
    <Card variant="outlined" sx={{ borderColor: selected?.id === m.id ? 'primary.main' : undefined }}>
      <CardActionArea onClick={() => setSelected(m)} aria-label={`Open ${m.name}`} sx={{ minHeight: 44 }}>
        <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 1, alignItems: 'flex-start' }}>
            <Box sx={{ minWidth: 0 }}>
              <CodeText>{m.name}</CodeText>
              <Typography variant="caption" color="text.secondary" component="p">
                {metricScope(m)}
              </Typography>
            </Box>
            <ReviewStatusChip reviewStatus={m.reviewStatus} checkStatus={m.checkStatus} />
          </Box>
          {m.regeneratedProposal && (
            <Box>
              <ProposalChip />
            </Box>
          )}
          <Typography variant="body2" color={m.summary.question ? 'text.primary' : 'text.secondary'}>
            {m.summary.question ?? 'No business question given'}
          </Typography>
          <Typography variant="body2" sx={{ color: m.checkStatus === 'failed' ? 'error.main' : 'text.secondary' }}>
            {metricEvidenceText(m)}
          </Typography>
          <SourceLine element={m} names={partNames} />
        </CardContent>
      </CardActionArea>
    </Card>
  );

  const panel = selected ? (
    <MetricPanel
      modelId={modelId}
      metric={selected}
      canWrite={canWrite}
      busy={busy || recheckingId !== null}
      rechecking={recheckingId === selected.id}
      headingId={panelHeadingId}
      onAccept={() => void decide(selected, 'accepted')}
      onReject={() => void decide(selected, 'rejected')}
      onReopen={() => void decide(selected, 'needs_review')}
      onEdit={() => openEditor(selected, 'form')}
      onRecheck={() => void recheck(selected)}
      recheckBlocked={blocksMetric(warehouse, document, findMetric(document, selected.key))}
      onViewYaml={() => openEditor(selected, 'yaml')}
      onClose={() => setSelected(null)}
      historySlot={<ElementHistoryLink modelId={modelId} element={selected} />}
      proposalSlot={
        <ProposalNotice modelId={modelId} element={selected} modelVersion={modelVersion} canWrite={canWrite} onResolved={afterWrite} onReload={onReload} />
      }
    />
  ) : null;

  const items = data?.items ?? [];
  const searching = q.length > 0 || filter !== 'all' || order.namesOnly;
  const addMetric = () => setEditor({ opened: null, tab: 'form' });

  return (
    <Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          color="primary"
          value={filter}
          aria-label="Filter metrics"
          onChange={(_e, v: MetricFilter | null) => {
            if (v) setFilter(v);
          }}
          sx={{
            flexWrap: 'wrap',
            gap: 1,
            // Separate outlined buttons (mock 1), not one joined group: override the grouped borders and margins
            '& .MuiToggleButtonGroup-grouped, & .MuiToggleButtonGroup-grouped:not(:first-of-type), & .MuiToggleButtonGroup-grouped:not(:last-of-type)': {
              minHeight: 44,
              px: 2,
              textTransform: 'none',
              border: 1,
              borderColor: 'divider',
              borderRadius: 1,
              ml: 0,
            },
            '& .MuiToggleButtonGroup-grouped.Mui-selected': { borderColor: 'primary.main' },
          }}
        >
          {FILTERS.map((f) => (
            <ToggleButton key={f.value} value={f.value}>
              {counts ? `${f.label} · ${f.count(counts).toLocaleString('en-US')}` : f.label}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
        {canWrite && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
            <Button variant="contained" onClick={() => void acceptAllPassed()} disabled={busy || recheckingId !== null}>
              Accept all that passed
            </Button>
            <Button variant="outlined" color="error" onClick={() => void deleteRejected()} disabled={busy || recheckingId !== null || (counts?.rejected ?? 0) === 0}>
              Delete rejected
            </Button>
            <WarehouseAction>
              <Button variant="outlined" startIcon={<AddIcon aria-hidden />} onClick={addMetric} disabled={busy || recheckingId !== null}>
                Add metric
              </Button>
            </WarehouseAction>
          </Box>
        )}
      </Box>

      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 1.5, mb: 2 }}>
        <TextField
          type="search"
          size="small"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by name or question"
          inputProps={{ 'aria-label': 'Search metrics by name or question' }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" aria-hidden />
              </InputAdornment>
            ),
          }}
          sx={{ width: { xs: '100%', sm: 360 }, '& .MuiInputBase-root': { minHeight: 44 } }}
        />
        <SortSelect order={order} />
        <NamesOnlyFilter order={order} />
      </Box>

      {writeError && (
        <Alert
          severity={writeError.stale ? 'warning' : 'error'}
          role="alert"
          sx={{ mb: 2 }}
          onClose={() => setWriteError(null)}
          action={
            writeError.stale ? (
              <Button color="inherit" size="small" onClick={() => { setWriteError(null); onReload(); setReloadKey((k) => k + 1); }}>
                Reload
              </Button>
            ) : undefined
          }
        >
          {writeError.stale ? STALE_VERSION_MESSAGE : writeError.message}
        </Alert>
      )}

      <Box sx={{ display: 'flex', gap: 2.5, alignItems: 'flex-start' }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          {loadError ? (
            <ErrorBanner error={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
          ) : loading && !data ? (
            <ListSkeleton rows={5} />
          ) : items.length === 0 ? (
            <EmptyState
              Icon={MetricIcon}
              title={searching ? 'No metrics match' : 'This model has no metrics'}
              body={searching ? 'Try another filter or search.' : 'Metrics appear here when the model is generated or a person adds them.'}
              action={canWrite && !warehouse.blocked && !searching ? { key: 'add', label: 'Add metric', Icon: AddIcon, onClick: addMetric } : undefined}
            />
          ) : (
            <Paper variant="outlined" sx={{ overflow: 'hidden', border: isDesktop ? undefined : 0, bgcolor: isDesktop ? undefined : 'transparent', '& .MuiTableCell-root': beside ? { px: 1 } : undefined }}>
              <ResponsiveList
                aria-label="Metrics"
                items={items}
                columns={columns}
                renderCard={renderCard}
                getKey={(m) => m.id}
                onRowClick={(m) => setSelected(m)}
                footer={
                  data && data.totalPages > 1 ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 1, py: 1.5 }}>
                      <Typography variant="body2" color="text.secondary">
                        {`${((data.page - 1) * data.pageSize + 1).toLocaleString('en-US')}–${Math.min(data.page * data.pageSize, data.total).toLocaleString('en-US')} of ${data.total.toLocaleString('en-US')}`}
                      </Typography>
                      <Pagination
                        count={data.totalPages}
                        page={data.page}
                        onChange={(_e, p) => setPage(p)}
                        size={isPhone ? 'large' : 'medium'}
                        aria-label="Pages of metrics"
                      />
                    </Box>
                  ) : undefined
                }
              />
            </Paper>
          )}
        </Box>
        {isWide && panel && (
          <Paper variant="outlined" component="aside" aria-labelledby={panelHeadingId} sx={{ flex: `0 0 ${PANEL_WIDTH}px`, maxWidth: PANEL_WIDTH, position: 'sticky', top: 16 }}>
            {panel}
          </Paper>
        )}
      </Box>

      {!isWide && (
        <Drawer
          anchor="right"
          open={panel !== null}
          onClose={() => setSelected(null)}
          PaperProps={{ sx: { width: { xs: '100%', sm: PANEL_WIDTH } }, 'aria-labelledby': panelHeadingId } as object}
        >
          {panel}
        </Drawer>
      )}

      {editor && (
        <MetricEditor
          key={editor.opened?.element.id ?? 'new'}
          modelId={modelId}
          document={document}
          modelVersion={modelVersion}
          opened={editor.opened}
          canWrite={canWrite}
          initialTab={editor.tab}
          onSaved={editorSaved}
          onClose={() => setEditor(null)}
          onReload={onReload}
        />
      )}

      <Snackbar open={toast !== null} autoHideDuration={5000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity={toast?.severity ?? 'success'} onClose={() => setToast(null)} sx={{ width: '100%' }}>
          {toast?.text}
        </Alert>
      </Snackbar>
    </Box>
  );
}
