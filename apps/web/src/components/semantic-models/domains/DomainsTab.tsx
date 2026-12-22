/**
 * The Domains tab of a semantic model (SMQ.21, mock 5): the business domains
 * that group its datasets. A banner says how many domains the AI suggested;
 * one card per domain (name, status, description, dataset count, where it
 * came from) and an "Unassigned" card; then the datasets with a domain
 * picker per row, a filter by domain, a search and "Move selected to…".
 *
 * Data: `GET /semantic-models/:id/domains`. Every change is one
 * `PUT /domains` with `If-Match` (the version this tab loaded): accept, edit,
 * merge, remove, add, move. A 409 for a stale version says so and offers
 * Reload. "Suggest again" asks the AI (`POST /domains/suggest`, which saves
 * nothing) and opens a review dialog; only "Apply selected" writes.
 *
 * Write controls need `semantic_models:write`; suggesting also needs
 * `semantic_models:generate`. Without them the cards and the table still show.
 * `?domain=<name>` (or `?unassigned=1`) opens the table on one domain.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Card, CardContent, Chip, InputAdornment, Pagination, Paper, Snackbar, TextField, Typography } from '@mui/material';
import { Add as AddIcon, AutoAwesome as SuggestIcon, Category as DomainIcon, Search as SearchIcon } from '@mui/icons-material';
import {
  domainWriteErrorMessage,
  getDomains,
  isLlmNotConfigured,
  isStaleVersion,
  putDomains,
  suggestDomains,
  suggestErrorMessage,
  STALE_VERSION_MESSAGE,
  type DomainDataset,
  type DomainSuggestion,
  type DomainsView,
  type ModelDomain,
  type PutDomainsBody,
} from '../../../services/semanticModelDomains';
import { usePermissions } from '../../../hooks/usePermissions';
import { CardSkeleton, EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useBreakpoint, useConfirm, type Column } from '../../../ui';
import { LLM_PROVIDERS_ADMIN_PATH } from '../../data-agent/NoLlmProviderBanner';
import { CodeText } from '../review/ReviewParts';
import { reasonSentence } from '../review/reasonSentences';
import { DomainCard, UnassignedCard } from './DomainCard';
import { DomainEditDialog } from './DomainEditDialog';
import { DomainPicker, UNASSIGNED_LABEL, plural } from './DomainParts';
import { PickDomainDialog } from './PickDomainDialog';
import { SuggestReviewDialog } from './SuggestReviewDialog';
import {
  acceptAllBody,
  acceptBody,
  addBody,
  applySuggestionBody,
  editBody,
  mergeBody,
  moveBody,
  planSuggestion,
  removeBody,
  sameDomain,
  type SuggestionPlan,
} from './domainChanges';

/** Rows of the datasets table per page. */
export const DOMAIN_DATASETS_PAGE_SIZE = 50;

export interface DomainsTabProps {
  modelId: string;
  /** The page's model version: the tab loads again when another tab changed the model. */
  modelVersion: number;
  /** `semantic_models:write`. */
  canWrite: boolean;
  /** `semantic_models:generate`: "Suggest again" (with `canWrite`, since a suggestion is applied by a write). */
  canGenerate: boolean;
  /** After a write: reload the model and the summary, so the other tabs send the new version. */
  onChanged: () => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
}

/** The domain the table shows: every dataset, the unassigned ones, or one domain. */
type Filter = { kind: 'all' } | { kind: 'unassigned' } | { kind: 'domain'; name: string };

type Notice = { severity: 'info' | 'warning' | 'error'; text: string; llm?: boolean };

type Picking = { kind: 'merge'; from: ModelDomain } | { kind: 'move'; datasets: string[] };

function datasetTitle(d: DomainDataset): string {
  return d.label || d.name;
}

export function DomainsTab({ modelId, modelVersion, canWrite, canGenerate, onChanged, onReload }: DomainsTabProps) {
  const { isPhone, isDesktop } = useBreakpoint();
  const confirm = useConfirm();
  const { hasPermission } = usePermissions();
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState<DomainsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<{ message: string; stale: boolean } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ domain: ModelDomain | null } | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [review, setReview] = useState<{ suggestion: DomainSuggestion; plan: SuggestionPlan } | null>(null);
  const request = useRef(0);
  const tableRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = ++request.current;
    setLoadError(null);
    getDomains(modelId)
      .then((result) => {
        if (id === request.current) setView(result);
      })
      .catch((err) => {
        if (id === request.current) setLoadError(err instanceof Error ? err.message : 'The domains could not be loaded');
      });
  }, [modelId, reloadKey, modelVersion]);

  // ---------------------------------------------------------------- filter

  const filter: Filter = useMemo(() => {
    if (params.get('unassigned') === '1') return { kind: 'unassigned' };
    const wanted = params.get('domain');
    const match = wanted ? view?.domains.find((d) => sameDomain(d.name, wanted)) : undefined;
    return match ? { kind: 'domain', name: match.name } : { kind: 'all' };
  }, [params, view]);

  const setFilter = useCallback(
    (next: Filter) => {
      const p = new URLSearchParams(params);
      p.delete('domain');
      p.delete('unassigned');
      if (next.kind === 'domain') p.set('domain', next.name);
      if (next.kind === 'unassigned') p.set('unassigned', '1');
      setParams(p, { replace: true });
      setPage(1);
    },
    [params, setParams],
  );

  const show = (next: Filter) => {
    setFilter(next);
    tableRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (view?.datasets ?? []).filter((d) => {
      if (filter.kind === 'unassigned' && d.domain !== null) return false;
      if (filter.kind === 'domain' && !sameDomain(d.domain, filter.name)) return false;
      return term === '' || d.name.toLowerCase().includes(term) || (d.label ?? '').toLowerCase().includes(term);
    });
  }, [view, filter, search]);
  const totalPages = Math.max(1, Math.ceil(rows.length / DOMAIN_DATASETS_PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pageRows = rows.slice((currentPage - 1) * DOMAIN_DATASETS_PAGE_SIZE, currentPage * DOMAIN_DATASETS_PAGE_SIZE);

  // ---------------------------------------------------------------- writes

  /** One `PUT /domains` based on the version this tab holds. True when it was saved. */
  const write = async (body: PutDomainsBody, message: string): Promise<boolean> => {
    if (!view) return false;
    setBusy(true);
    try {
      const next = await putDomains(modelId, body, view.modelVersion);
      setView(next);
      setSelected(new Set());
      setWriteError(null);
      setToast(message);
      onChanged();
      return true;
    } catch (err) {
      setWriteError({ message: domainWriteErrorMessage(err), stale: isStaleVersion(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const reload = () => {
    setWriteError(null);
    onReload();
    setReloadKey((k) => k + 1);
  };

  const accept = (domain: ModelDomain) => void write(acceptBody(view!, [domain.name]), `${domain.name} accepted`);

  const acceptAll = () => {
    const n = view!.domains.filter((d) => d.status === 'suggested').length;
    void write(acceptAllBody(view!), `${plural(n, 'domain', 'domains')} accepted`);
  };

  const saveDomain = async (form: { name: string; description: string }) => {
    if (!view || !editing) return;
    const current = editing.domain;
    const ok = current ? await write(editBody(view, current.name, form), `${form.name} saved`) : await write(addBody(view, form), `${form.name} added`);
    if (!ok) return;
    setEditing(null);
    // The table keeps showing the domain under its new name
    if (current && filter.kind === 'domain' && sameDomain(filter.name, current.name)) setFilter({ kind: 'domain', name: form.name });
  };

  const remove = async (domain: ModelDomain) => {
    const ok = await confirm({
      title: `Remove ${domain.name}?`,
      body:
        domain.datasetCount > 0
          ? `Its ${plural(domain.datasetCount, 'dataset becomes', 'datasets become')} ${UNASSIGNED_LABEL}. The datasets stay in the model.`
          : 'It holds no datasets. Nothing else changes.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (ok) void write(removeBody(view!, domain.name), `${domain.name} removed`);
  };

  const pick = async (target: string | null) => {
    if (!view || !picking) return;
    const ok =
      picking.kind === 'merge'
        ? target !== null && (await write(mergeBody(view, picking.from.name, target), `${picking.from.name} merged into ${target}`))
        : await write(moveBody(view, picking.datasets, target), `${plural(picking.datasets.length, 'dataset', 'datasets')} moved to ${target ?? UNASSIGNED_LABEL}`);
    if (ok) setPicking(null);
  };

  const moveOne = (dataset: DomainDataset, target: string | null) =>
    void write(moveBody(view!, [dataset.name], target), `${datasetTitle(dataset)} moved to ${target ?? UNASSIGNED_LABEL}`);

  // ---------------------------------------------------------------- suggestion

  const suggest = async () => {
    if (!view) return;
    const ok = await confirm({
      title: 'Suggest domains with AI',
      body: 'The AI reads the names and descriptions of the datasets and proposes domains. This uses AI tokens. Nothing changes until you apply what you want to keep.',
      confirmLabel: 'Suggest',
    });
    if (!ok) return;
    setSuggesting(true);
    setNotice(null);
    try {
      const suggestion = await suggestDomains(modelId);
      const { report } = suggestion;
      if (report.answer === 'skipped') {
        setNotice({ severity: 'info', text: `No domains were suggested. ${reasonSentence(report.skippedReason ?? 'unknown_error') ?? ''}`.trim() });
      } else if (report.answer === 'failed') {
        setNotice({ severity: 'warning', text: 'The AI could not suggest domains, and the datasets have no database schema to group them by.' });
      } else {
        setReview({ suggestion, plan: planSuggestion(view, suggestion) });
      }
    } catch (err) {
      if (isLlmNotConfigured(err)) setNotice({ severity: 'warning', text: 'No AI provider is set up, so domains cannot be suggested.', llm: true });
      else setNotice({ severity: 'error', text: suggestErrorMessage(err) });
    } finally {
      setSuggesting(false);
    }
  };

  const applySuggestion = async (ticked: Set<string>) => {
    if (!view || !review) return;
    await write(applySuggestionBody(view, review.plan, ticked), `${plural(ticked.size, 'dataset', 'datasets')} moved`);
    // Saved or not, the review closes: after a failed write its message shows on the tab
    setReview(null);
  };

  // ---------------------------------------------------------------- render

  if (loadError && !view) return <ErrorBanner error={loadError} onRetry={() => setReloadKey((k) => k + 1)} />;
  if (!view) {
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }} aria-busy="true">
        <CardSkeleton rows={2} />
        <ListSkeleton rows={5} />
      </Box>
    );
  }

  const canSuggest = canWrite && canGenerate && view.datasets.length > 0;
  const canAdd = canWrite && view.datasets.length > 0;
  const domainNames = view.domains.map((d) => d.name);
  const suggested = view.domains.filter((d) => d.status === 'suggested');
  const suggestedDatasets = suggested.reduce((n, d) => n + d.datasetCount, 0);
  const canManageLlm = hasPermission('llm_providers:write');

  const alerts = (
    <>
      {loadError && <ErrorBanner error={loadError} onRetry={() => setReloadKey((k) => k + 1)} />}
      {writeError && (
        <Alert
          severity={writeError.stale ? 'warning' : 'error'}
          role="alert"
          sx={{ mb: 2, overflowWrap: 'anywhere' }}
          onClose={() => setWriteError(null)}
          action={
            writeError.stale ? (
              <Button color="inherit" size="small" onClick={reload}>
                Reload
              </Button>
            ) : undefined
          }
        >
          {writeError.stale ? STALE_VERSION_MESSAGE : writeError.message}
        </Alert>
      )}
      {notice && (
        <Alert
          severity={notice.severity}
          role={notice.severity === 'info' ? 'status' : 'alert'}
          sx={{ mb: 2, overflowWrap: 'anywhere' }}
          onClose={() => setNotice(null)}
          action={
            notice.llm && canManageLlm ? (
              <Button color="inherit" size="small" component={RouterLink} to={LLM_PROVIDERS_ADMIN_PATH}>
                Add a provider
              </Button>
            ) : undefined
          }
        >
          {notice.text}
          {notice.llm && !canManageLlm && ' Ask an administrator to add one.'}
        </Alert>
      )}
    </>
  );

  const suggestButton = (label: string, variant: 'contained' | 'outlined') =>
    canSuggest ? (
      <Button variant={variant} startIcon={<SuggestIcon aria-hidden />} onClick={() => void suggest()} disabled={busy || suggesting}>
        {suggesting ? 'Asking the AI…' : label}
      </Button>
    ) : null;
  const newButton = (variant: 'contained' | 'outlined') =>
    canAdd ? (
      <Button variant={variant} startIcon={<AddIcon aria-hidden />} onClick={() => setEditing({ domain: null })} disabled={busy}>
        New domain
      </Button>
    ) : null;

  const dialogs = (
    <>
      <DomainEditDialog open={editing !== null} domain={editing?.domain ?? null} view={view} busy={busy} onClose={() => setEditing(null)} onSave={(form) => void saveDomain(form)} />
      <PickDomainDialog
        open={picking !== null}
        title={picking?.kind === 'merge' ? `Merge ${picking.from.name} into…` : `Move ${plural(picking?.kind === 'move' ? picking.datasets.length : 0, 'dataset', 'datasets')} to…`}
        body={
          picking?.kind === 'merge'
            ? `Its ${plural(picking.from.datasetCount, 'dataset moves', 'datasets move')} to the domain you pick, and ${picking.from.name} is removed.`
            : undefined
        }
        domains={picking?.kind === 'merge' ? domainNames.filter((n) => !sameDomain(n, picking.from.name)) : domainNames}
        allowUnassigned={picking?.kind === 'move'}
        confirmLabel={picking?.kind === 'merge' ? 'Merge' : 'Move'}
        busy={busy}
        onClose={() => setPicking(null)}
        onPick={(target) => void pick(target)}
      />
      <SuggestReviewDialog review={review} busy={busy} onClose={() => setReview(null)} onApply={(ticked) => void applySuggestion(ticked)} />
      <Snackbar open={toast !== null} autoHideDuration={5000} onClose={() => setToast(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity="success" onClose={() => setToast(null)} sx={{ width: '100%' }}>
          {toast}
        </Alert>
      </Snackbar>
    </>
  );

  if (view.domains.length === 0) {
    const hasData = view.datasets.length > 0;
    return (
      <Box>
        {alerts}
        <Paper variant="outlined">
          <EmptyState
            Icon={DomainIcon}
            title="No domains yet"
            body={
              hasData
                ? 'A domain groups the datasets of one part of the business, such as Sales or Purchasing. Domains only change how the model is shown.'
                : 'Domains group the datasets of a model. This model has no datasets yet.'
            }
          />
          {(canSuggest || canAdd) && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 1, pb: { xs: 4, sm: 6 }, mt: { xs: -2, sm: -3 }, px: 2, '& .MuiButton-root': { minHeight: 44 } }}>
              {suggestButton('Suggest domains', 'contained')}
              {newButton(canSuggest ? 'outlined' : 'contained')}
            </Box>
          )}
        </Paper>
        {dialogs}
      </Box>
    );
  }

  const selection = canWrite
    ? {
        selected,
        onToggle: (name: string) =>
          setSelected((s) => {
            const next = new Set(s);
            if (next.has(name)) next.delete(name);
            else next.add(name);
            return next;
          }),
        onToggleAll: () =>
          setSelected((s) => {
            const next = new Set(s);
            const all = pageRows.every((d) => next.has(d.name));
            for (const d of pageRows) {
              if (all) next.delete(d.name);
              else next.add(d.name);
            }
            return next;
          }),
      }
    : undefined;

  const domainCell = (d: DomainDataset) =>
    canWrite ? (
      <DomainPicker domains={domainNames} value={d.domain} onChange={(target) => moveOne(d, target)} label={`Domain of ${d.name}`} disabled={busy} />
    ) : (
      <Typography variant="body2" color={d.domain ? 'text.primary' : 'text.secondary'} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
        {d.domain ?? UNASSIGNED_LABEL}
      </Typography>
    );

  const why = (d: DomainDataset) => d.reason ?? (d.domain ? 'No reason recorded.' : 'No domain yet.');

  const columns: Column<DomainDataset>[] = [
    {
      key: 'dataset',
      header: 'Dataset',
      width: '28%',
      render: (d) => (
        <Box sx={{ minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {d.label && <Typography variant="body2">{d.label}</Typography>}
          <CodeText>{d.name}</CodeText>
        </Box>
      ),
    },
    {
      key: 'schema',
      header: 'Schema',
      width: '14%',
      hideBelow: 'lg',
      render: (d) => (d.schema ? <CodeText>{d.schema}</CodeText> : <Typography variant="body2" color="text.secondary">None</Typography>),
    },
    {
      key: 'why',
      header: 'Why it is here',
      // The reason is a sentence: it takes the flexible width and wraps.
      width: '38%',
      grow: true,
      render: (d) => (
        <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
          {why(d)}
        </Typography>
      ),
    },
    { key: 'domain', header: 'Domain', width: '20%', render: (d) => <Box sx={{ minWidth: 200 }}>{domainCell(d)}</Box> },
  ];

  const renderCard = (d: DomainDataset) => (
    <Card variant="outlined">
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 1, '&:last-child': { pb: 2 } }}>
        <Box sx={{ minWidth: 0 }}>
          {d.label && <Typography variant="body2">{d.label}</Typography>}
          <CodeText>{d.name}</CodeText>
          {d.schema && (
            <Typography variant="caption" component="p" color="text.secondary">
              {`Schema ${d.schema}`}
            </Typography>
          )}
        </Box>
        <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
          {why(d)}
        </Typography>
        {domainCell(d)}
      </CardContent>
    </Card>
  );

  const chip = (label: string, count: number, active: boolean, next: Filter) => (
    <Chip
      key={label}
      label={`${label} · ${count.toLocaleString('en-US')}`}
      color={active ? 'primary' : 'default'}
      variant={active ? 'filled' : 'outlined'}
      onClick={() => setFilter(next)}
      aria-pressed={active}
      sx={{ minHeight: 44, borderRadius: 22, px: 0.5, maxWidth: '100%' }}
    />
  );

  return (
    <Box>
      {alerts}

      <Paper
        variant="outlined"
        component="section"
        aria-label="Domains of the model"
        sx={{
          p: { xs: 2, sm: 2.5 },
          mb: 2,
          display: 'flex',
          flexDirection: { xs: 'column', md: 'row' },
          alignItems: { xs: 'stretch', md: 'center' },
          gap: 2,
          borderColor: suggested.length > 0 ? 'warning.main' : undefined,
        }}
      >
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="subtitle1" component="h2" sx={{ fontWeight: 600 }}>
            {suggested.length > 0
              ? `AI suggested ${plural(suggested.length, 'domain', 'domains')} for ${plural(suggestedDatasets, 'dataset', 'datasets')}`
              : `${plural(view.domains.length, 'domain', 'domains')} for ${plural(view.datasets.length - view.unassignedCount, 'dataset', 'datasets')}`}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {suggested.length > 0
              ? 'Accept the ones that fit, or change them. Domains only change how the model is shown.'
              : view.unassignedCount > 0
                ? `${plural(view.unassignedCount, 'dataset has', 'datasets have')} no domain yet.`
                : 'Every dataset has a domain.'}
          </Typography>
        </Box>
        {(canWrite || canSuggest) && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44, flexGrow: { xs: 1, md: 0 } } }}>
            {canWrite && suggested.length > 0 && (
              <Button variant="contained" onClick={acceptAll} disabled={busy}>
                Accept all
              </Button>
            )}
            {suggestButton('Suggest again', 'outlined')}
            {newButton('outlined')}
          </Box>
        )}
      </Paper>

      <Box
        component="ul"
        aria-label="Domains"
        sx={{ listStyle: 'none', p: 0, m: 0, mb: 3, display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' } }}
      >
        {view.domains.map((d) => (
          <DomainCard
            key={d.name}
            domain={d}
            active={filter.kind === 'domain' && sameDomain(filter.name, d.name)}
            canWrite={canWrite}
            busy={busy}
            canMerge={view.domains.length > 1}
            onShow={() => show({ kind: 'domain', name: d.name })}
            onAccept={() => accept(d)}
            onEdit={() => setEditing({ domain: d })}
            onMerge={() => setPicking({ kind: 'merge', from: d })}
            onRemove={() => void remove(d)}
          />
        ))}
        <UnassignedCard count={view.unassignedCount} active={filter.kind === 'unassigned'} onShow={() => show({ kind: 'unassigned' })} />
      </Box>

      <Box component="section" aria-labelledby="domain-datasets-title" ref={tableRef} sx={{ scrollMarginTop: 80 }}>
        <Typography id="domain-datasets-title" variant="h6" component="h2" sx={{ mb: 1.5 }}>
          Datasets
        </Typography>
        <Box role="group" aria-label="Filter datasets by domain" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mb: 2 }}>
          {chip('All', view.datasets.length, filter.kind === 'all', { kind: 'all' })}
          {view.domains.map((d) => chip(d.name, d.datasetCount, filter.kind === 'domain' && sameDomain(filter.name, d.name), { kind: 'domain', name: d.name }))}
          {chip(UNASSIGNED_LABEL, view.unassignedCount, filter.kind === 'unassigned', { kind: 'unassigned' })}
        </Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, mb: 2 }}>
          <TextField
            type="search"
            size="small"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by name"
            inputProps={{ 'aria-label': 'Search datasets by name' }}
            InputProps={{
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" aria-hidden />
                </InputAdornment>
              ),
            }}
            sx={{ width: { xs: '100%', sm: 320 }, '& .MuiInputBase-root': { minHeight: 44 } }}
          />
          {canWrite && selected.size > 0 && (
            <Box role="status" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5, flexGrow: { xs: 1, sm: 0 } }}>
              <Typography variant="body2">{`${selected.size.toLocaleString('en-US')} selected`}</Typography>
              <Button variant="contained" onClick={() => setPicking({ kind: 'move', datasets: [...selected] })} disabled={busy} sx={{ minHeight: 44 }}>
                Move selected to…
              </Button>
              <Button onClick={() => setSelected(new Set())} disabled={busy} sx={{ minHeight: 44 }}>
                Clear
              </Button>
            </Box>
          )}
        </Box>

        {rows.length === 0 ? (
          <EmptyState
            Icon={DomainIcon}
            title="No datasets match"
            body={search.trim() ? 'Try another search or domain.' : filter.kind === 'unassigned' ? 'Every dataset has a domain.' : 'This domain holds no datasets yet.'}
          />
        ) : (
          <Paper variant="outlined" sx={{ overflow: 'hidden', border: isDesktop ? undefined : 0, bgcolor: isDesktop ? undefined : 'transparent' }}>
            <ResponsiveList
              aria-label="Datasets and their domains"
              items={pageRows}
              columns={columns}
              renderCard={renderCard}
              getKey={(d) => d.name}
              getLabel={datasetTitle}
              selection={selection}
              footer={
                <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', flexWrap: 'wrap', gap: 1, py: 1.5 }}>
                  <Typography variant="body2" color="text.secondary">
                    {`${((currentPage - 1) * DOMAIN_DATASETS_PAGE_SIZE + 1).toLocaleString('en-US')}–${Math.min(currentPage * DOMAIN_DATASETS_PAGE_SIZE, rows.length).toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')}`}
                  </Typography>
                  {totalPages > 1 && (
                    <Pagination count={totalPages} page={currentPage} onChange={(_e, p) => setPage(p)} size={isPhone ? 'large' : 'medium'} aria-label="Pages of datasets" />
                  )}
                </Box>
              }
            />
          </Paper>
        )}
      </Box>

      {dialogs}
    </Box>
  );
}
