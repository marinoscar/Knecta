/**
 * The Glossary tab of an ontology (BO.12): every concept in alphabetical
 * order, as a read view for business users: display name, other names,
 * description (clamped, expandable), domain (a value type with no domain
 * shows none, rather than "Unassigned"). A letter index jumps to a
 * letter; search narrows by name, display name and other names; the page
 * prints as a plain document (Print expands every description it has).
 *
 * Data: `GET /business/concepts` (100 a page, read until all are loaded).
 * The list row carries the first 160 characters of a description; "Read
 * more" loads the concept (`GET /business/concepts/:name`) for the rest and
 * its other names. A concept's name opens its details (the concept drawer
 * of the Graph tab) when the page passes `onOpenConcept`. A model above the
 * API's safety limit shows `LayerNotice` first (#699).
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Button,
  Chip,
  InputAdornment,
  LinearProgress,
  Link,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { MenuBookOutlined as GlossaryIcon, Print as PrintIcon, Search as SearchIcon } from '@mui/icons-material';
import { getConcept, listConcepts } from '../../../services/businessOntology';
import type { ConceptDetail, ConceptListRow, LayerSlice } from '../../../services/businessOntology';
import { EmptyState, ErrorBanner, ListSkeleton } from '../../../ui';
import { LayerNotice } from './LayerNotice';

/** Rows per request (the API's maximum). */
export const GLOSSARY_PAGE_SIZE = 100;
/** Concepts read at most (30 requests). */
export const GLOSSARY_MAX = 3000;
export const GLOSSARY_SEARCH_DEBOUNCE_MS = 250;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const OTHER = '#';

/** The index letter of a name: A to Z, or "#" for anything else. */
export function letterOf(name: string): string {
  const first = name
    .trim()
    .charAt(0)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
  return first >= 'A' && first <= 'Z' && first.length === 1 ? first : OTHER;
}

/** Shown name of a row. */
export const glossaryTitle = (row: ConceptListRow) => row.displayName || row.name;

/** Rows grouped by letter, alphabetical by shown name. */
export function groupByLetter(rows: ConceptListRow[]): Array<{ letter: string; rows: ConceptListRow[] }> {
  const sorted = [...rows].sort((a, b) => glossaryTitle(a).localeCompare(glossaryTitle(b), 'en', { sensitivity: 'base' }) || a.name.localeCompare(b.name));
  const groups = new Map<string, ConceptListRow[]>();
  for (const row of sorted) {
    const letter = letterOf(glossaryTitle(row));
    const list = groups.get(letter) ?? [];
    list.push(row);
    groups.set(letter, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === OTHER ? 1 : b === OTHER ? -1 : a.localeCompare(b)))
    .map(([letter, list]) => ({ letter, rows: list }));
}

function useAllConcepts(ontologyId: string, q: string) {
  const [rows, setRows] = useState<ConceptListRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  /** Kept while a search loads, so the notice does not come and go. */
  const [layer, setLayer] = useState<LayerSlice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setRows([]);
    setTotal(null);
    (async () => {
      let page = 1;
      const all: ConceptListRow[] = [];
      for (;;) {
        const res = await listConcepts(ontologyId, { page, pageSize: GLOSSARY_PAGE_SIZE, sort: 'name', q: q || undefined });
        if (cancelled) return;
        all.push(...res.items);
        setRows([...all]);
        setTotal(res.total);
        if (page === 1) setLayer(res);
        if (page >= res.totalPages || res.items.length === 0 || all.length >= GLOSSARY_MAX) break;
        page += 1;
      }
    })()
      .catch((err: unknown) => !cancelled && setError(err instanceof Error ? err.message : 'Failed to load the glossary'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [ontologyId, q]);
  return { rows, total, layer, loading, error };
}

function documentDescription(detail: ConceptDetail | undefined): string | null {
  const d = detail?.document?.description;
  return typeof d === 'string' && d.trim() ? d : null;
}

/** One glossary entry; memoised, since rows arrive a page at a time. */
const Entry = memo(function Entry({ ontologyId, row, onOpenConcept }: { ontologyId: string; row: ConceptListRow; onOpenConcept?: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<ConceptDetail | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const title = glossaryTitle(row);
  // The row's summary is cut at 160 characters; a longer description ends in "…" or fills the cut.
  const maybeLonger = !!row.summary && row.summary.length >= 150;
  const synonyms = detail?.synonyms ?? row.synonyms ?? [];
  const description = (open && documentDescription(detail)) || row.summary;

  const expand = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (detail || loading) return;
    setLoading(true);
    getConcept(ontologyId, row.name)
      .then(setDetail)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : 'Failed to load the concept'))
      .finally(() => setLoading(false));
  };

  return (
    <Box component="article" aria-label={title} sx={{ py: 1.5, borderBottom: 1, borderColor: 'divider', breakInside: 'avoid' }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 1 }}>
        <Typography variant="h6" component="h4" sx={{ fontSize: '1.05rem' }}>
          {onOpenConcept ? (
            <Link
              component="button"
              type="button"
              onClick={() => onOpenConcept(row.name)}
              aria-label={`Open the details of ${title}`}
              underline="hover"
              sx={{ font: 'inherit', textAlign: 'left', verticalAlign: 'baseline', minHeight: { xs: 44, sm: 'auto' } }}
            >
              {title}
            </Link>
          ) : (
            title
          )}
        </Typography>
        {row.displayName && row.displayName !== row.name && (
          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
            {row.name}
          </Typography>
        )}
        {row.type === 'value' && <Chip size="small" variant="outlined" label="Value type" />}
        <Box sx={{ flex: 1 }} />
        {(row.domain != null || row.type !== 'value') && (
          <Typography variant="body2" color="text.secondary">
            {row.domain ?? 'Unassigned'}
          </Typography>
        )}
      </Box>
      {synonyms.length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.25 }}>
          Also called: {synonyms.join(', ')}
        </Typography>
      )}
      {description ? (
        <Typography
          variant="body2"
          className={open ? undefined : 'glossary-clamp'}
          sx={{
            mt: 0.5,
            whiteSpace: 'pre-line',
            ...(open ? {} : { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }),
          }}
        >
          {description}
        </Typography>
      ) : (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, fontStyle: 'italic' }}>
          No description yet.
        </Typography>
      )}
      {error && <ErrorBanner error={error} onClose={() => setError(null)} />}
      {(maybeLonger || row.synonyms === undefined) && (
        <Link
          component="button"
          variant="body2"
          onClick={expand}
          aria-expanded={open}
          className="no-print"
          sx={{ mt: 0.5, minHeight: { xs: 44, sm: 'auto' } }}
        >
          {open ? (loading ? 'Loading\u2026' : 'Show less') : 'Read more'}
        </Link>
      )}
    </Box>
  );
});

export interface GlossaryPanelProps {
  ontologyId: string;
  ontologyName: string;
  /** The search in the URL. */
  q: string;
  onSearch: (q: string) => void;
  /** Open a concept's details (the drawer of the Graph tab). */
  onOpenConcept?: (name: string) => void;
}

export function GlossaryPanel({ ontologyId, ontologyName, q, onSearch, onOpenConcept }: GlossaryPanelProps) {
  const [text, setText] = useState(q);
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    const next = text.trim();
    if (next === q) return undefined;
    const timer = setTimeout(() => onSearchRef.current(next), GLOSSARY_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, q]);

  const { rows, total, layer, loading, error } = useAllConcepts(ontologyId, q);
  const groups = useMemo(() => groupByLetter(rows), [rows]);
  const present = new Set(groups.map((g) => g.letter));
  const anchor = (letter: string) => `glossary-${letter === OTHER ? 'other' : letter}`;

  // The API counts the loaded part of a model above its safety limit (#699): without a search, say of how many.
  const whole = !q && layer?.layerTruncated && layer.layerTotals ? layer.layerTotals.concepts : null;

  const jump = (letter: string) => {
    const el = document.getElementById(anchor(letter));
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    (el?.querySelector('h3') as HTMLElement | null)?.focus?.();
  };

  return (
    <Box
      component="section"
      aria-label="Glossary"
      sx={{
        '@media print': {
          '& .no-print': { display: 'none !important' },
          '& .glossary-clamp': { display: 'block !important', WebkitLineClamp: 'unset !important', overflow: 'visible !important' },
        },
      }}
    >
      {layer?.layerTruncated && (
        <Box sx={{ mb: 1.5 }}>
          <LayerNotice slice={layer} />
        </Box>
      )}
      <Box className="no-print" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, mb: 1.5 }}>
        <TextField
          size="small"
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, 200))}
          placeholder="Search the glossary"
          inputProps={{ 'aria-label': 'Search the glossary' }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
          }}
          sx={{ flex: { xs: '1 1 100%', sm: '0 1 360px' } }}
        />
        <Box sx={{ flex: 1 }} />
        {total !== null && (
          <Typography variant="body2" color="text.secondary" aria-live="polite">
            {new Intl.NumberFormat('en').format(total)}
            {whole !== null && whole > total ? ` of ${new Intl.NumberFormat('en').format(whole)}` : ''} {total === 1 ? 'concept' : 'concepts'}
          </Typography>
        )}
        <Button startIcon={<PrintIcon />} onClick={() => window.print()} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
          Print
        </Button>
      </Box>

      <Paper
        variant="outlined"
        component="nav"
        aria-label="Letter index"
        className="no-print"
        sx={{ position: 'sticky', top: 0, zIndex: 1, mb: 2, px: 1, py: 0.5, display: 'flex', flexWrap: 'wrap', gap: 0.25 }}
      >
        {[...LETTERS, OTHER].map((letter) => (
          <Button
            key={letter}
            size="small"
            disabled={!present.has(letter)}
            onClick={() => jump(letter)}
            aria-label={letter === OTHER ? 'Other characters' : `Letter ${letter}`}
            sx={{ minWidth: { xs: 36, sm: 30 }, minHeight: { xs: 40, sm: 30 }, px: 0.5 }}
          >
            {letter}
          </Button>
        ))}
      </Paper>

      <Typography variant="h5" component="h2" sx={{ display: 'none', '@media print': { display: 'block', mb: 2 } }}>
        {ontologyName}: glossary
      </Typography>

      {error && <ErrorBanner error={error} />}
      {loading && rows.length === 0 && <ListSkeleton rows={6} />}
      {loading && rows.length > 0 && total !== null && (
        <LinearProgress
          variant="determinate"
          value={Math.min(100, (rows.length / Math.max(1, Math.min(total, GLOSSARY_MAX))) * 100)}
          aria-label="Loading the glossary"
          className="no-print"
          sx={{ mb: 1 }}
        />
      )}
      {!loading && !error && rows.length === 0 && (
        <EmptyState
          Icon={GlossaryIcon}
          title={q ? 'No concept matches' : 'No concepts yet'}
          body={q ? 'Try another name.' : 'Concepts appear here once the business model has them.'}
        />
      )}
      {total !== null && total > GLOSSARY_MAX && !loading && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          Showing the first {new Intl.NumberFormat('en').format(GLOSSARY_MAX)} of {new Intl.NumberFormat('en').format(total)}. Search to narrow the list.
        </Typography>
      )}

      <Stack spacing={2}>
        {groups.map((group) => (
          <Box key={group.letter} component="section" id={anchor(group.letter)} aria-label={group.letter === OTHER ? 'Other characters' : `Letter ${group.letter}`}>
            <Typography variant="h5" component="h3" tabIndex={-1} color="primary" sx={{ borderBottom: 2, borderColor: 'primary.main', pb: 0.25, scrollMarginTop: 64 }}>
              {group.letter}
            </Typography>
            {group.rows.map((row) => (
              <Entry key={row.name} ontologyId={ontologyId} row={row} onOpenConcept={onOpenConcept} />
            ))}
          </Box>
        ))}
      </Stack>
    </Box>
  );
}

export default GlossaryPanel;
