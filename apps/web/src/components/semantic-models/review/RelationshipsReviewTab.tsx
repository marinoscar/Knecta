/**
 * The Relationships tab of a semantic model (SMQ.13, mock 3): how each join
 * was found and the proof behind it. Filters with counts (All, Declared in
 * the database, Inferred, Not proven; kept in the address) and a search by
 * dataset or column; one page of 50 at a time from `GET /elements?kind=relationship`. Rejected
 * proposals are listed too, as "Rejected by checks", and can be accepted.
 * In a model over several connections, the relationships between two of them
 * carry a chip and have a filter of their own (#646).
 * Selecting a relationship opens its panel beside the list (from `lg` up) or
 * in a drawer (full screen on a phone).
 *
 * Writes (`semantic_models:write` only) send `If-Match` with the model
 * version: Accept and Reject one relationship, "Accept all proven" (behind
 * `useConfirm` with the count), "Add relationship" and Edit (both in
 * `authoring/RelationshipEditor`, #624) and "Run the proof again"
 * (`POST /elements/:id/recheck`), which updates the evidence and the status in
 * place.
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
import { Add as AddIcon, Search as SearchIcon, Hub as RelationshipIcon } from '@mui/icons-material';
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
import type { SemanticModelSource } from '../../../types';
import type { Fragment } from '../../../services/semanticModelAuthoring';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useBreakpoint, useConfirm, type Column } from '../../../ui';
import { WarehouseAction, blocksDatasets, useWarehouseAccess } from '../../access/WarehouseAccess';
import { CodeText, breakAtDots, decisionMessage } from './ReviewParts';
import { RelationshipPanel, RelationshipStatusChip, relationshipTitle } from './RelationshipPanel';
import { ProposalChip, ProposalNotice } from '../regeneration/ProposalCompare';
import { RelationshipEditor, type SaveOutcome } from '../authoring';
import { findRelationship } from './relationshipDocument';
import { AcrossConnectionsChip } from '../AcrossConnectionsChip';
import { acrossConnectionsOf } from './acrossConnections';
import { listElementsWhere } from './filterElements';
import { cardinalityLabel, foundLabel, joinText, proofSentence } from './relationshipEvidence';
import { NamesOnlyFilter, SortSelect, SourceLine } from './ReviewOrderControls';
import { useContextPartNames } from './useContextPartNames';
import { useAddressFilter, type AddressFilter } from './useAddressFilter';
import { useReviewOrder } from './useReviewOrder';
import { useElementLink } from './useElementLink';

export type RelationshipFilter = 'all' | 'declared' | 'inferred' | 'across' | 'not_proven';

interface OriginCounts {
  declared: number;
  inferred: number;
}

/** `address`: how a link names the filter. Each check status that is not a proof opens "Not proven", which shows them together. */
const FILTERS: (AddressFilter<RelationshipFilter> & { label: string; query: Partial<ElementQuery> })[] = [
  { value: 'all', label: 'All', query: {} },
  { value: 'declared', label: 'Declared in the database', address: { origin: ['declared'] }, query: { origin: ['declared'] } },
  { value: 'inferred', label: 'Inferred', address: { origin: ['inferred'] }, query: { origin: ['inferred', 'model_suggested'] } },
  { value: 'across', label: 'Across connections', address: { origin: ['across'] }, query: {} },
  { value: 'not_proven', label: 'Not proven', address: { check: ['inconclusive', 'failed', 'not_checked'] }, query: { check: ['inconclusive', 'failed', 'not_checked'] } },
];

function filterCount(f: RelationshipFilter, counts: ElementCounts | null, origins: OriginCounts | null, across: number | null): number | null {
  if (f === 'across') return across;
  if (f === 'all') return counts?.total ?? null;
  if (f === 'not_proven') return counts ? counts.total - counts.checks.passed : null;
  return origins ? origins[f] : null;
}

const SEARCH_DELAY_MS = 300;
const PANEL_WIDTH = 420;

export interface RelationshipsReviewTabProps {
  modelId: string;
  /** The stored Ossie document (Edit reads the relationship and the dataset fields from it). */
  document: Record<string, unknown> | null;
  /** The sources of the model: with several, the relationships between two of them are told apart (#646). */
  sources?: readonly SemanticModelSource[];
  /** The version every write sends as `If-Match`. */
  modelVersion: number;
  /** Relationship counts of `GET /elements/summary`; null while loading. */
  counts: ElementCounts | null;
  canWrite: boolean;
  /** After a write: reload the model and the summary. */
  onChanged: () => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function RelationshipsReviewTab({ modelId, document, sources, modelVersion, counts, canWrite, onChanged, onReload }: RelationshipsReviewTabProps) {
  const warehouse = useWarehouseAccess();
  const { isPhone, isDesktop } = useBreakpoint();
  /** The panel fits beside the list; below, it is a drawer, as in the Datasets tab. */
  const isWide = !useMediaQuery(useTheme().breakpoints.down('lg'));
  const confirm = useConfirm();
  const panelHeadingId = useId();
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const { several, isAcross } = useMemo(() => acrossConnectionsOf(document, sources), [document, sources]);
  const filters = useMemo(() => FILTERS.filter((f) => several || f.value !== 'across'), [several]);
  const [filter, setFilter] = useAddressFilter(filters, () => setPage(1));
  const [data, setData] = useState<ElementPage | null>(null);
  const [origins, setOrigins] = useState<OriginCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<ModelElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [writeError, setWriteError] = useState<{ message: string; stale: boolean } | null>(null);
  const [toast, setToast] = useState<{ text: string; severity: 'success' | 'info' | 'warning' } | null>(null);
  /** The open editor: a stored relationship with its fragment, or a new one. */
  const [editing, setEditing] = useState<{ element: ModelElement | null; fragment?: Fragment } | null>(null);
  const order = useReviewOrder(useCallback(() => setPage(1), []));
  const partNames = useContextPartNames(modelId, useMemo(() => (data?.items ?? []).flatMap((i) => i.provenance ?? []), [data]));
  const request = useRef(0);
  const joinLabel = (r: ModelElement) => (several ? breakAtDots(joinText(r)) : joinText(r));
  // The list follows the model version, not each new document object
  const isAcrossRef = useRef(isAcross);
  isAcrossRef.current = isAcross;
  /** How many there are: known once the filter has read them. */
  const [acrossCount, setAcrossCount] = useState<number | null>(null);
  useEffect(() => setAcrossCount(null), [modelId, modelVersion]);

  useElementLink({ modelId, kind: 'relationship', onFound: setSelected, onMissing: (text) => setToast({ text, severity: 'info' }) });

  useEffect(() => {
    if (search.trim() === q) return; // nothing new to search: the page stays
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(t);
  }, [search, q]);

  const query = useMemo<ElementQuery>(
    () => ({ kind: 'relationship', ...FILTERS.find((f) => f.value === filter)!.query, ...(q.length > 0 ? { q } : {}), ...order.query, page }),
    [filter, q, order.query, page],
  );

  useEffect(() => {
    const id = ++request.current;
    setLoading(true);
    setLoadError(null);
    (filter === 'across' ? listElementsWhere(modelId, { kind: 'relationship', ...(q ? { q } : {}), ...order.query }, isAcrossRef.current, page) : listElements(modelId, query))
      .then((result) => {
        if (id !== request.current) return;
        if (filter === 'across' && q === '' && !order.query.source) setAcrossCount(result.total);
        setData(result);
        setSelected((s) => (s ? result.items.find((i) => i.id === s.id) ?? s : s));
      })
      .catch((err) => {
        if (id === request.current) setLoadError(err instanceof Error ? err.message : 'The relationships could not be loaded');
      })
      .finally(() => {
        if (id === request.current) setLoading(false);
      });
  }, [modelId, query, filter, q, order.query, page, reloadKey, modelVersion]);

  // Counts by origin: two one-row requests (the summary counts by status only)
  useEffect(() => {
    let live = true;
    Promise.all([
      listElements(modelId, { kind: 'relationship', origin: ['declared'], pageSize: 1 }),
      listElements(modelId, { kind: 'relationship', origin: ['inferred', 'model_suggested'], pageSize: 1 }),
    ])
      .then(([d, i]) => live && setOrigins({ declared: d.total, inferred: i.total }))
      .catch(() => live && setOrigins(null));
    return () => {
      live = false;
    };
  }, [modelId, modelVersion, reloadKey]);

  const afterWrite = useCallback(
    (message: string) => {
      setToast({ text: message, severity: 'success' });
      setWriteError(null);
      setReloadKey((k) => k + 1);
      onChanged();
    },
    [onChanged],
  );

  const afterEditor = (outcome: SaveOutcome) => {
    setEditing(null);
    setSelected(outcome.element);
    afterWrite(outcome.message);
    // Stored, but the check or the acceptance after it was not done: say so
    if (!outcome.complete) setToast({ text: outcome.message, severity: 'warning' });
  };

  const openEditor = (element: ModelElement) => {
    const fragment = findRelationship(document, element.key);
    if (fragment) setEditing({ element, fragment });
    else setWriteError({ message: STALE_VERSION_MESSAGE, stale: true });
  };

  const failWrite = (err: unknown) => setWriteError({ message: writeErrorMessage(err), stale: isStaleVersion(err) });

  const decide = async (r: ModelElement, status: ReviewStatus) => {
    setBusy(true);
    try {
      await reviewElement(modelId, r.id, status, modelVersion);
      setSelected((s) => (s && s.id === r.id ? { ...s, reviewStatus: status, inModel: status !== 'rejected' } : s));
      afterWrite(decisionMessage(r.name, status));
    } catch (err) {
      failWrite(err);
    } finally {
      setBusy(false);
    }
  };

  const recheck = async (r: ModelElement) => {
    setRechecking(true);
    try {
      const { element } = await recheckElement(modelId, r.id, modelVersion);
      // Evidence and status in place; the list and counts follow the new model version
      setSelected((s) => (s && s.id === element.id ? element : s));
      setData((d) => (d ? { ...d, items: d.items.map((i) => (i.id === element.id ? element : i)) } : d));
      setToast({ text: `Proof of ${r.name} ran again: ${proofSentence(element)}`, severity: 'success' });
      setWriteError(null);
      onChanged();
    } catch (err) {
      failWrite(err);
    } finally {
      setRechecking(false);
    }
  };

  const acceptAllProven = async () => {
    setBusy(true);
    try {
      const waiting = await listElements(modelId, { kind: 'relationship', status: 'needs_review', check: 'passed', pageSize: 1 });
      if (waiting.total === 0) {
        setToast({ text: 'No proven relationship is waiting for review', severity: 'info' });
        return;
      }
      const ok = await confirm({
        title: 'Accept all proven',
        body: `Accept ${plural(waiting.total, 'relationship', 'relationships')} whose proof passed and that wait for review? Relationships that are not proven are not touched.`,
        confirmLabel: `Accept ${waiting.total.toLocaleString('en-US')}`,
      });
      if (!ok) return;
      const result = await bulkElements(modelId, { action: 'accept', kind: 'relationship', filter: { status: 'needs_review' } }, modelVersion);
      afterWrite(`${plural(result.changed ?? 0, 'relationship', 'relationships')} accepted`);
    } catch (err) {
      failWrite(err);
    } finally {
      setBusy(false);
    }
  };

  const proofColor = (r: ModelElement) => (r.checkStatus === 'failed' ? 'error.main' : 'text.secondary');

  // Beside the panel the table is too narrow for the two columns the panel shows itself
  const beside = isWide && selected !== null;
  const allColumns: Column<ModelElement>[] = [
    {
      key: 'join',
      header: 'From and to',
      render: (r) => (
        <>
          <Typography variant="body2" sx={{ minWidth: 130, fontFamily: 'monospace', fontWeight: 500, color: 'primary.main', overflowWrap: 'anywhere', whiteSpace: 'normal' }}>
            {joinLabel(r)}
          </Typography>
          <SourceLine element={r} names={partNames} />
          {isAcross(r) && (
            <Box sx={{ mt: 0.5 }}>
              <AcrossConnectionsChip />
            </Box>
          )}
        </>
      ),
    },
    { key: 'cardinality', header: 'Cardinality', render: (r) => <Typography variant="body2" sx={{ whiteSpace: 'normal', minWidth: 64 }}>{cardinalityLabel(r)}</Typography> },
    {
      key: 'origin',
      // The header wraps like its cells
      header: (
        <Box component="span" sx={{ display: 'block', whiteSpace: 'normal', minWidth: 84 }}>
          How it was found
        </Box>
      ),
      render: (r) => <Typography variant="body2" sx={{ whiteSpace: 'normal', minWidth: 84 }}>{foundLabel(r)}</Typography>,
    },
    {
      key: 'proof',
      header: 'Proof',
      render: (r) => (
        <Typography variant="body2" sx={{ whiteSpace: 'normal', minWidth: 110, color: proofColor(r) }}>
          {proofSentence(r)}
        </Typography>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5 }}>
          <RelationshipStatusChip reviewStatus={r.reviewStatus} checkStatus={r.checkStatus} />
          {r.regeneratedProposal && <ProposalChip />}
        </Box>
      ),
    },
  ];
  const columns = beside ? allColumns.filter((c) => c.key !== 'cardinality' && c.key !== 'origin') : allColumns;

  const renderCard = (r: ModelElement) => (
    <Card variant="outlined" sx={{ borderColor: selected?.id === r.id ? 'primary.main' : undefined }}>
      <CardActionArea onClick={() => setSelected(r)} aria-label={`Open ${relationshipTitle(r)}`} sx={{ minHeight: 44 }}>
        <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 1, alignItems: 'flex-start' }}>
            <Box sx={{ minWidth: 0 }}>
              <CodeText>{joinLabel(r)}</CodeText>
            </Box>
            <RelationshipStatusChip reviewStatus={r.reviewStatus} checkStatus={r.checkStatus} />
          </Box>
          {isAcross(r) && (
            <Box>
              <AcrossConnectionsChip />
            </Box>
          )}
          {r.regeneratedProposal && (
            <Box>
              <ProposalChip />
            </Box>
          )}
          <Typography variant="body2" color="text.secondary">
            {`${cardinalityLabel(r)} · ${foundLabel(r)}`}
          </Typography>
          <Typography variant="body2" sx={{ color: proofColor(r) }}>
            {proofSentence(r)}
          </Typography>
          <SourceLine element={r} names={partNames} />
        </CardContent>
      </CardActionArea>
    </Card>
  );

  const panel = selected ? (
    <RelationshipPanel
      modelId={modelId}
      relationship={selected}
      acrossConnections={isAcross(selected)}
      canWrite={canWrite}
      busy={busy}
      rechecking={rechecking}
      headingId={panelHeadingId}
      onAccept={() => void decide(selected, 'accepted')}
      onReject={() => void decide(selected, 'rejected')}
      onReopen={() => void decide(selected, 'needs_review')}
      onEdit={() => openEditor(selected)}
      onRecheck={() => void recheck(selected)}
      recheckBlocked={blocksDatasets(warehouse, document, [selected.summary.from, selected.summary.to].filter((n): n is string => !!n))}
      onClose={() => setSelected(null)}
      historySlot={<ElementHistoryLink modelId={modelId} element={selected} />}
      proposalSlot={
        <ProposalNotice modelId={modelId} element={selected} modelVersion={modelVersion} canWrite={canWrite} onResolved={afterWrite} onReload={onReload} />
      }
    />
  ) : null;

  const items = data?.items ?? [];
  const searching = q.length > 0 || filter !== 'all' || order.namesOnly;

  return (
    <Box>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'space-between', mb: 2 }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          color="primary"
          value={filter}
          aria-label="Filter relationships"
          onChange={(_e, v: RelationshipFilter | null) => {
            if (v) setFilter(v);
          }}
          sx={{
            flexWrap: 'wrap',
            gap: 1,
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
          {filters.map((f) => {
            const n = filterCount(f.value, counts, origins, acrossCount);
            return (
              <ToggleButton key={f.value} value={f.value}>
                {n === null ? f.label : `${f.label} · ${n.toLocaleString('en-US')}`}
              </ToggleButton>
            );
          })}
        </ToggleButtonGroup>
        {canWrite && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
            <WarehouseAction>
              <Button variant="outlined" startIcon={<AddIcon />} onClick={() => setEditing({ element: null })} disabled={busy || rechecking || !document}>
                Add relationship
              </Button>
            </WarehouseAction>
            <Button variant="contained" onClick={() => void acceptAllProven()} disabled={busy || rechecking}>
              Accept all proven
            </Button>
          </Box>
        )}
      </Box>

      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 1.5, mb: 2 }}>
        <TextField
          type="search"
          size="small"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by dataset or column"
          inputProps={{ 'aria-label': 'Search relationships by dataset or column' }}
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
              <Button
                color="inherit"
                size="small"
                onClick={() => {
                  setWriteError(null);
                  onReload();
                  setReloadKey((k) => k + 1);
                }}
              >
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
              Icon={RelationshipIcon}
              title={searching ? 'No relationships match' : 'This model has no relationships'}
              body={searching ? 'Try another filter or search.' : 'Relationships appear here when the model is generated or a person adds them.'}
            />
          ) : (
            <Paper variant="outlined" sx={{ overflow: 'hidden', border: isDesktop ? undefined : 0, bgcolor: isDesktop ? undefined : 'transparent', '& .MuiTableCell-root': beside ? { px: 1 } : undefined }}>
              <ResponsiveList
                aria-label="Relationships"
                items={items}
                columns={columns}
                renderCard={renderCard}
                getKey={(r) => r.id}
                onRowClick={(r) => setSelected(r)}
                footer={
                  data && data.totalPages > 1 ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 1, py: 1.5 }}>
                      <Typography variant="body2" color="text.secondary">
                        {`${((data.page - 1) * data.pageSize + 1).toLocaleString('en-US')}–${Math.min(data.page * data.pageSize, data.total).toLocaleString('en-US')} of ${data.total.toLocaleString('en-US')}`}
                      </Typography>
                      <Pagination count={data.totalPages} page={data.page} onChange={(_e, p) => setPage(p)} size={isPhone ? 'large' : 'medium'} aria-label="Pages of relationships" />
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

      {editing && (
        <RelationshipEditor
          key={editing.element?.id ?? 'new'}
          modelId={modelId}
          modelVersion={modelVersion}
          document={document}
          element={editing.element}
          initialFragment={editing.fragment}
          canWrite={canWrite}
          onClose={() => setEditing(null)}
          onSaved={afterEditor}
          onReload={onReload}
        />
      )}

      <Snackbar
        open={toast !== null}
        autoHideDuration={toast?.severity === 'warning' ? null : 5000}
        // A warning says what was not done: it stays until it is closed
        onClose={(_e, reason) => (toast?.severity === 'warning' && reason === 'clickaway' ? undefined : setToast(null))}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert severity={toast?.severity ?? 'success'} onClose={() => setToast(null)} sx={{ width: '100%' }}>
          {toast?.text}
        </Alert>
      </Snackbar>
    </Box>
  );
}
