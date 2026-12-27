/**
 * Browse (BO.12): the list fallback that always works, whatever the size of
 * the ontology. Left, the "kind of" tree; right, the concept table (through
 * `ResponsiveList`, cards on a phone) with filter chips (All domains, each
 * domain, Calculated, Not connected, Needs attention), search on names as
 * you type, and pages of 50. A row opens the concept's details.
 *
 * Every filter lives in the URL (the panel owns it).
 *
 * With `ontologies:write` (SMQ.21) rows can be selected: a checkbox per row
 * in the table, and a "Select" mode on the cards. The selection is kept while
 * the person pages and filters, and "Assign domain…" sets the domain of all
 * of it in one write (at most 500 concepts; the bar says so past that).
 *
 * On a phone (BO.15) Browse is where the Graph tab opens; "Show graph" sits
 * beside "Kinds of things" and goes to the graph.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Paper, Snackbar } from '@mui/material';
import {
  Box,
  Chip,
  Collapse,
  Button,
  InputAdornment,
  Pagination,
  Stack,
  TextField,
  Typography,
  useTheme,
} from '@mui/material';
import {
  AccountTreeOutlined as TreeIcon,
  ChecklistOutlined as SelectIcon,
  HubOutlined as GraphIcon,
  Search as SearchIcon,
  TableRowsOutlined as ListIcon,
} from '@mui/icons-material';
import { MAX_ASSIGN_CONCEPTS, UNASSIGNED_DOMAIN, assignConceptDomain, domainWriteError, isStaleLayer, listConcepts } from '../../../services/businessOntology';
import type { BusinessSummary, ConceptListPage, ConceptListRow } from '../../../services/businessOntology';
import { EmptyState, ErrorBanner, ListSkeleton, ResponsiveList, useBreakpoint } from '../../../ui';
import type { Column } from '../../../ui';
import { GraphToolbar } from './GraphToolbar';
import type { ScaleToolbarProps } from './DomainsView';
import { KindTree } from './KindTree';
import { STATUS_HELP, STATUS_LABELS } from './businessGraphModel';
import { statusColors } from './businessGraphStyle';
import { BROWSE_FLAGS, BROWSE_SEARCH_DEBOUNCE_MS, FLAG_LABELS, browseQuery, flagCount, rangeText } from './browseModel';
import type { BrowseState } from './browseModel';
import { AssignDomainDialog } from './domains/AssignDomainDialog';
import { DOMAINS_NOT_LOADED_MESSAGE, useBusinessDomains } from './domains/useBusinessDomains';

export type { BrowseState } from './browseModel';

const nf = new Intl.NumberFormat('en');

function StatusText({ row }: { row: ConceptListRow }) {
  const theme = useTheme();
  if (row.calculated) {
    return (
      <Typography variant="body2" color="secondary.main" component="span">
        Calculated
      </Typography>
    );
  }
  if (!row.status) return <Typography variant="body2" color="text.secondary" component="span">{'\u2014'}</Typography>;
  const color = statusColors(theme)[row.status];
  const hollow = row.status === 'none';
  return (
    <Box component="span" title={STATUS_HELP[row.status]} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, whiteSpace: 'nowrap' }}>
      <Box
        component="span"
        aria-hidden
        sx={{ width: 9, height: 9, borderRadius: '50%', flex: 'none', bgcolor: hollow ? 'transparent' : color, border: 1.5, borderStyle: 'solid', borderColor: color }}
      />
      <Typography variant="body2" component="span">
        {STATUS_LABELS[row.status]}
      </Typography>
    </Box>
  );
}

const oneLine = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' } as const;

/** "Also called client, account" when the row carries other names. */
export function alsoCalledText(row: ConceptListRow): string | null {
  const names = (row.synonyms ?? []).filter((n) => n.trim());
  return names.length > 0 ? `Also called ${names.join(', ')}` : null;
}

const COLUMNS: Column<ConceptListRow>[] = [
  {
    key: 'concept',
    header: 'Concept',
    render: (r) => {
      const also = alsoCalledText(r);
      return (
        <>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {r.displayName || r.name}
          </Typography>
          {also && (
            <Typography variant="caption" color="text.secondary" sx={{ ...oneLine, maxWidth: 200 }} title={also}>
              {also}
            </Typography>
          )}
        </>
      );
    },
    width: 180,
  },
  { key: 'kindOf', header: 'A kind of', render: (r) => r.kindOf[0] ?? '\u2014', width: 140 },
  { key: 'domain', header: 'Domain', render: (r) => r.domain ?? 'Unassigned', width: 130 },
  {
    key: 'meaning',
    header: 'Meaning',
    grow: true,
    render: (r) => (
      <Typography variant="body2" color="text.secondary" sx={{ ...oneLine, maxWidth: { md: 260, lg: 420 } }} title={r.summary ?? undefined}>
        {r.summary || '\u2014'}
      </Typography>
    ),
  },
  { key: 'links', header: 'Links', align: 'right', render: (r) => nf.format(r.linkCount), width: 70 },
  { key: 'attributes', header: 'Attributes', align: 'right', render: (r) => nf.format(r.attributeCount), width: 90 },
  { key: 'data', header: 'Data', render: (r) => <StatusText row={r} />, width: 150 },
];

function ConceptCard({ row }: { row: ConceptListRow }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
        <Typography variant="subtitle2" sx={{ flex: 1 }} noWrap>
          {row.displayName || row.name}
        </Typography>
        <StatusText row={row} />
      </Box>
      <Typography variant="caption" color="text.secondary" component="p">
        {[row.kindOf[0] ? `A kind of ${row.kindOf[0]}` : null, row.domain ?? 'Unassigned', `${row.linkCount} links`, `${row.attributeCount} attributes`]
          .filter(Boolean)
          .join(' \u00b7 ')}
      </Typography>
      {alsoCalledText(row) && (
        <Typography variant="caption" color="text.secondary" component="p">
          {alsoCalledText(row)}
        </Typography>
      )}
      {row.summary && (
        <Typography variant="body2" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
          {row.summary}
        </Typography>
      )}
    </Box>
  );
}

export interface BrowseViewProps {
  ontologyId: string;
  summary: BusinessSummary | null;
  state: BrowseState;
  onChange: (changes: Partial<BrowseState>) => void;
  onOpenConcept: (name: string) => void;
  toolbarProps: ScaleToolbarProps;
  /** Phone only: "Show graph" (BO.15). */
  onShowGraph?: () => void;
  /** `ontologies:write`: rows can be selected and given a domain (SMQ.21). */
  canWrite?: boolean;
  /** No semantic model (#1229): no concept can have data, so "Needs attention" would be all of them and is not offered. */
  businessOnly?: boolean;
  /** Bump to read the page again (a domain changed elsewhere). */
  reloadKey?: number;
  /** After "Assign domain…" saved: refresh the other slices on screen. */
  onDomainsChanged?: () => void;
}

/** "3 concepts" */
const conceptsText = (n: number) => `${nf.format(n)} ${n === 1 ? 'concept' : 'concepts'}`;

export function BrowseView({ ontologyId, summary, state, onChange, onOpenConcept, toolbarProps, onShowGraph, canWrite = false, businessOnly = false, reloadKey = 0, onDomainsChanged }: BrowseViewProps) {
  const { isPhone, isDesktop } = useBreakpoint();
  const [page, setPage] = useState<ConceptListPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState(state.q);
  const [treeOpen, setTreeOpen] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // Selection (SMQ.21): concept names, kept across pages and filters until assigned or cleared.
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Cards (below `md`) show checkboxes only in select mode; the table always does. */
  const [selectMode, setSelectMode] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [listKey, setListKey] = useState(0);
  // The domains to offer and the layer version to send: read when the dialog opens.
  const domains = useBusinessDomains(ontologyId, canWrite && assignOpen);

  useEffect(() => setText(state.q), [state.q]);
  useEffect(() => {
    const q = text.trim();
    if (q === state.q) return undefined;
    const timer = setTimeout(() => onChangeRef.current({ q, page: 1 }), BROWSE_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, state.q]);

  const { domain, flag, q, page: pageNo, kind } = state;
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    listConcepts(ontologyId, browseQuery({ domain, flag, q, page: pageNo, kind }))
      .then((p) => !cancelled && setPage(p))
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : 'Failed to load the concepts'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, domain, flag, q, pageNo, kind, reloadKey, listKey]);

  const selecting = canWrite && (isDesktop || selectMode);
  const tooMany = selected.size > MAX_ASSIGN_CONCEPTS;
  const toggle = (name: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  /** The header checkbox: every row of this page, or none of them. Other pages keep their selection. */
  const togglePage = () =>
    setSelected((current) => {
      const names = (page?.items ?? []).map((r) => r.name);
      const all = names.length > 0 && names.every((n) => current.has(n));
      const next = new Set(current);
      for (const n of names) {
        if (all) next.delete(n);
        else next.add(n);
      }
      return next;
    });
  const clearSelection = () => {
    setSelected(new Set());
    setSelectMode(false);
  };

  const assign = async (target: string | null) => {
    const names = [...selected];
    setAssigning(true);
    setAssignError(null);
    try {
      const held = await domains.current();
      if (!held) {
        setAssignError(DOMAINS_NOT_LOADED_MESSAGE);
        return;
      }
      const result = await assignConceptDomain(ontologyId, names, target, held.layerVersion);
      domains.accept(result);
      const where = target ?? UNASSIGNED_DOMAIN;
      setNotice(
        result.changed === 0
          ? `Nothing changed: ${names.length === 1 ? 'the concept was' : 'the concepts were'} already ${target ? `in ${where}` : where}.`
          : `${conceptsText(result.changed)} ${result.changed === 1 ? 'is' : 'are'} now ${target ? `in ${where}` : where}.`,
      );
      setAssignOpen(false);
      clearSelection();
      setListKey((k) => k + 1);
      onDomainsChanged?.();
    } catch (err) {
      if (isStaleLayer(err)) {
        await domains.reload();
        setListKey((k) => k + 1);
        onDomainsChanged?.();
      }
      setAssignError(domainWriteError(err));
    } finally {
      setAssigning(false);
    }
  };

  const chip = (key: string, label: string, selected: boolean, onClick: () => void) => (
    <Chip
      key={key}
      label={label}
      color={selected ? 'primary' : 'default'}
      variant={selected ? 'filled' : 'outlined'}
      onClick={onClick}
      aria-pressed={selected}
      sx={{ minHeight: { xs: 44, sm: 32 }, borderRadius: { xs: 22, sm: 16 } }}
    />
  );

  const tree = (
    <Box
      component="aside"
      aria-label="Kinds of things"
      sx={{
        flex: 'none',
        width: { xs: '100%', md: 300 },
        maxHeight: { xs: 320, md: 'none' },
        overflowY: 'auto',
        borderRight: { xs: 0, md: 1 },
        borderBottom: { xs: 1, md: 0 },
        borderColor: 'divider',
        bgcolor: 'background.paper',
        p: 1,
      }}
    >
      <Typography variant="overline" color="text.secondary" component="h3" sx={{ px: 1 }}>
        Kinds of things
      </Typography>
      <KindTree ontologyId={ontologyId} selected={kind} onSelect={(name) => onChange({ kind: name, page: 1 })} />
      <Typography variant="caption" color="text.secondary" component="p" sx={{ px: 1, pt: 1.5 }}>
        A concept with two parents is listed under each of them.
      </Typography>
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <GraphToolbar {...toolbarProps} countText={page ? `${nf.format(page.total)} ${page.total === 1 ? 'concept' : 'concepts'}` : undefined} />
      <Box sx={{ flex: '1 1 0', minHeight: 0, display: 'flex', flexDirection: { xs: 'column', md: 'row' }, overflow: { xs: 'auto', md: 'hidden' } }}>
        {isPhone ? (
          <Box sx={{ flex: 'none', borderBottom: 1, borderColor: 'divider' }}>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, p: 1 }}>
              <Button
                startIcon={treeOpen ? <ListIcon /> : <TreeIcon />}
                onClick={() => setTreeOpen((o) => !o)}
                aria-expanded={treeOpen}
                sx={{ minHeight: 44 }}
              >
                {treeOpen ? 'Hide kinds of things' : 'Kinds of things'}
              </Button>
              {onShowGraph && (
                <Button variant="outlined" startIcon={<GraphIcon />} onClick={onShowGraph} sx={{ minHeight: 44, ml: 'auto' }}>
                  Show graph
                </Button>
              )}
            </Box>
            <Collapse in={treeOpen} unmountOnExit>
              {tree}
            </Collapse>
          </Box>
        ) : (
          tree
        )}
        <Box component="section" aria-label="Concepts" sx={{ flex: '1 1 0', minWidth: 0, overflowY: { md: 'auto' }, p: { xs: 1.5, md: 2 } }}>
          <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mb: 1.5 }} role="group" aria-label="Filters">
            {chip('all', 'All domains', !domain, () => onChange({ domain: null, page: 1 }))}
            {(summary?.domains ?? []).map((d) =>
              chip(`d:${d.name}`, d.name, domain === d.name, () => onChange({ domain: domain === d.name ? null : d.name, page: 1 })),
            )}
            {BROWSE_FLAGS.filter((f) => f !== 'attention' || !businessOnly || flag === f).map((f) => {
              const n = flagCount(f, summary);
              return chip(`f:${f}`, n === null ? FLAG_LABELS[f] : `${FLAG_LABELS[f]} \u00b7 ${nf.format(n)}`, flag === f, () =>
                onChange({ flag: flag === f ? null : f, page: 1 }),
              );
            })}
          </Stack>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 1.5 }}>
            <TextField
              size="small"
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, 200))}
              placeholder="Find a concept by name"
              inputProps={{ 'aria-label': 'Find a concept by name' }}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" />
                  </InputAdornment>
                ),
              }}
              sx={{ flex: { xs: '1 1 100%', sm: '0 1 320px' } }}
            />
            {kind && <Chip label={`Kinds of ${kind}`} onDelete={() => onChange({ kind: null, page: 1 })} />}
            {canWrite && !isDesktop && (
              <Button
                variant={selectMode ? 'contained' : 'outlined'}
                startIcon={<SelectIcon />}
                onClick={() => setSelectMode((on) => !on)}
                aria-pressed={selectMode}
                sx={{ minHeight: 44 }}
              >
                {selectMode ? 'Done selecting' : 'Select'}
              </Button>
            )}
            <Box sx={{ flex: 1 }} />
            {page && (
              <Typography variant="body2" color="text.secondary" aria-live="polite">
                {rangeText(page)}
              </Typography>
            )}
          </Box>

          {canWrite && selected.size > 0 && (
            <Paper
              variant="outlined"
              component="section"
              aria-label="Selection"
              sx={{ position: 'sticky', top: 0, zIndex: 3, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, px: 1.5, py: 1, mb: 1.5, '& .MuiButton-root': { minHeight: 44 } }}
            >
              <Box sx={{ flex: '1 1 200px', minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }} aria-live="polite">
                  {`${conceptsText(selected.size)} selected`}
                </Typography>
                {tooMany && (
                  <Typography variant="body2" color="error" role="alert">
                    {`A domain can be assigned to at most ${nf.format(MAX_ASSIGN_CONCEPTS)} concepts at a time. Clear ${nf.format(selected.size - MAX_ASSIGN_CONCEPTS)} of them, or assign in two steps.`}
                  </Typography>
                )}
              </Box>
              <Button
                variant="contained"
                disabled={tooMany}
                onClick={() => {
                  setAssignError(null);
                  setAssignOpen(true);
                }}
              >
                Assign domain…
              </Button>
              <Button onClick={clearSelection}>Clear selection</Button>
            </Paper>
          )}
          {error && <ErrorBanner error={error} onClose={() => setError(null)} />}
          {loading && !page && <ListSkeleton rows={8} />}
          {page && page.items.length === 0 && !loading && (
            <EmptyState Icon={SearchIcon} title="No concepts match" body="Clear a filter or try another name." />
          )}
          {page && page.items.length > 0 && (
            <Box sx={{ opacity: loading ? 0.6 : 1, transition: 'opacity 120ms' }} aria-busy={loading}>
              <ResponsiveList
                aria-label="Concepts"
                items={page.items}
                columns={COLUMNS}
                getKey={(r) => r.name}
                getLabel={(r) => r.displayName || r.name}
                renderCard={(r) => <ConceptCard row={r} />}
                onRowClick={(r) => onOpenConcept(r.name)}
                selection={selecting ? { selected, onToggle: toggle, onToggleAll: togglePage } : undefined}
                footer={
                  page.totalPages > 1 ? (
                    <Box sx={{ display: 'flex', justifyContent: 'center', py: 1.5 }}>
                      <Pagination
                        count={page.totalPages}
                        page={page.page}
                        onChange={(_e, p) => onChange({ page: p })}
                        siblingCount={isPhone ? 0 : 1}
                        aria-label="Pages of concepts"
                        sx={{ '& .MuiPaginationItem-root': { minWidth: { xs: 44, sm: 32 }, height: { xs: 44, sm: 32 } } }}
                      />
                    </Box>
                  ) : undefined
                }
              />
            </Box>
          )}
        </Box>
      </Box>
      {canWrite && (
        <AssignDomainDialog
          open={assignOpen}
          title={`Assign a domain to ${conceptsText(selected.size)}`}
          body="Every selected concept moves to the domain you choose. A new name creates the domain."
          domains={domains.names}
          busy={assigning}
          error={assignError}
          onClose={() => setAssignOpen(false)}
          onAssign={(target) => void assign(target)}
        />
      )}
      <Snackbar open={notice !== null} autoHideDuration={6000} onClose={(_e, reason) => reason !== 'clickaway' && setNotice(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert severity="success" variant="filled" onClose={() => setNotice(null)} sx={{ width: '100%' }}>
          {notice}
        </Alert>
      </Snackbar>
    </Box>
  );
}

export default BrowseView;
