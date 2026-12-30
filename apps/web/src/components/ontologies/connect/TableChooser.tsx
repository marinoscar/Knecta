/**
 * "Which table holds <concept>?" (OSL.2): the suggested tables, then every
 * table of the model by connection, with a preview of the highlighted one.
 * Below `sm` the list and the preview are two screens. Nothing is saved on the
 * server: the choice is handed to the page.
 */
import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowBack as BackIcon, Close as CloseIcon, Search as SearchIcon } from '@mui/icons-material';
import { Box, Button, Chip, Dialog, IconButton, InputAdornment, ListItemButton, TextField, Typography } from '@mui/material';

import { getOntologyGraphDataset } from '../../../services/api';
import type { MappingSuggestion } from '../../../services/connectData';
import type { OntologyDataLink } from '../../../types';
import { useBreakpoint } from '../../../ui';
import { MONO_FONT } from '../business/businessGraphStyle';
import { StrengthChip } from './StrengthChip';
import { countOf, datasetReason } from './connectText';
import { FromQueryChip } from './FromQueryChip';
import { connectionOf, foundBy, groupTables, sourceNames, suggestedTables, type LinkedTable, type SuggestedTable } from './tableList';
import { TablePreview, type PreviewState } from './TablePreview';

/** Rows of a group that are drawn at first, and more with each "Show more". */
const STEP = 50;

export interface TableChooserProps {
  ontologyId: string;
  /** The name of the concept. */
  label: string;
  item: MappingSuggestion | undefined;
  link: OntologyDataLink;
  /** The table the concept comes from now. */
  current: string | null;
  /** Field names that are loaded already, by table: the search looks in them too. */
  fieldNames: Record<string, string[]>;
  /** Null: leave the concept without data. */
  onChoose: (table: string | null) => void;
  onClose: () => void;
  /** At the bottom, beside the buttons: a further way on (OSL.3). */
  footerNote?: React.ReactNode;
}

export function TableChooser({ ontologyId, label, item, link, current, fieldNames, onChoose, onClose, footerNote }: TableChooserProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const groupId = useId();
  const [text, setText] = useState('');
  const q = useDeferredValue(text).trim().toLowerCase();
  const [source, setSource] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState(current);
  /** On a phone: the preview is open in place of the list. */
  const [looking, setLooking] = useState(false);
  const [shown, setShown] = useState<Record<string, number>>({});
  const [previews, setPreviews] = useState<Record<string, PreviewState>>({});

  const hidden = !!link.semanticModel?.hidden;
  const sources = useMemo(() => sourceNames(link), [link]);
  // Only what the graph has can be chosen.
  const tables = useMemo(() => link.tables.filter((t) => t.inGraph), [link]);
  const suggested = useMemo(() => suggestedTables(item, tables), [item, tables]);

  const known = useMemo(() => {
    const all: Record<string, string[]> = { ...fieldNames };
    for (const [name, p] of Object.entries(previews)) if (p.data) all[name] = p.data.fields.map((f) => String(f.properties?.name ?? '') || f.name);
    return all;
  }, [fieldNames, previews]);

  const { first, groups, found } = useMemo(() => {
    const found = new Map<string, string | null>();
    const fits = (t: LinkedTable) => {
      if (source !== null && t.sourceKey !== source) return false;
      const hit = foundBy(t.name, known[t.name], q);
      if (hit) found.set(t.name, hit.field);
      return !!hit;
    };
    const first = suggested.filter((s) => fits(s.table));
    const taken = new Set(suggested.map((s) => s.table.name));
    const groups = groupTables(tables.filter((t) => !taken.has(t.name) && fits(t)), sources, hidden).filter((g) => g.tables.length > 0);
    return { first, groups, found };
  }, [suggested, tables, sources, hidden, source, q, known]);

  // A new search or filter starts at the top of each group again.
  useEffect(() => setShown({}), [q, source]);

  const visible = [...first.map((s) => s.table.name), ...groups.flatMap((g) => g.tables.slice(0, shown[g.key] ?? STEP).map((t) => t.name))];
  // The current table of a long group may be further down than what is drawn: it stays highlighted.
  const listed = highlighted !== null && (visible.includes(highlighted) || groups.some((g) => g.tables.some((t) => t.name === highlighted)));
  const active = listed ? highlighted : null;
  const tabStop = active !== null && visible.includes(active) ? active : visible[0];
  const previewed = isPhone && !looking ? null : active;

  const asked = useRef(new Set<string>());
  const read = (name: string) => {
    asked.current.add(name);
    setPreviews((prev) => ({ ...prev, [name]: { data: null, error: null } }));
    getOntologyGraphDataset(ontologyId, name).then(
      (data) => setPreviews((prev) => ({ ...prev, [name]: { data, error: null } })),
      (err: unknown) => {
        asked.current.delete(name);
        setPreviews((prev) => ({ ...prev, [name]: { data: null, error: err instanceof Error && err.message ? err.message : 'The table could not be read' } }));
      },
    );
  };
  useEffect(() => {
    if (previewed !== null && !asked.current.has(previewed)) read(previewed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewed]);

  // Between the two screens of a phone the focus follows.
  const listRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const wasLooking = useRef(false);
  useEffect(() => {
    if (looking) headingRef.current?.focus();
    else if (wasLooking.current) listRef.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus();
    wasLooking.current = looking;
  }, [looking]);

  const options = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
  const move = (event: React.KeyboardEvent) => {
    const all = options();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to === undefined || at < 0) return;
    event.preventDefault();
    const next = all[Math.max(0, Math.min(all.length - 1, to))];
    next.focus();
    setHighlighted(next.dataset.table ?? null);
  };
  const intoList = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown') return;
    const all = options();
    const next = all.find((o) => o.tabIndex === 0) ?? all[0];
    if (!next) return;
    event.preventDefault();
    next.focus();
    setHighlighted(next.dataset.table ?? null);
  };

  const row = (table: LinkedTable, suggestion?: SuggestedTable) => {
    const where = suggestion ? connectionOf(table, sources) : null;
    const field = found.get(table.name);
    const selected = table.name === active;
    return (
      <ListItemButton
        key={table.name}
        component="div"
        role="option"
        data-table={table.name}
        aria-selected={selected}
        selected={selected}
        tabIndex={table.name === tabStop ? 0 : -1}
        onClick={() => {
          setHighlighted(table.name);
          if (isPhone) setLooking(true);
        }}
        sx={{ minHeight: 56, px: 1.5, gap: 1, border: 1, borderColor: selected ? 'primary.main' : 'transparent', borderRadius: 1 }}
      >
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="body2" sx={{ fontFamily: MONO_FONT, overflowWrap: 'anywhere' }}>
            {table.name}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5 }}>
            <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {[where, countOf(table.fieldCount, 'field')].filter(Boolean).join(' · ')}
            </Typography>
            {table.kind === 'query' && <FromQueryChip />}
          </Box>
          {field && (
            <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
              Has the field {field}
            </Typography>
          )}
        </Box>
        {suggestion && <StrengthChip strength={suggestion.strength} />}
      </ListItemButton>
    );
  };

  const heading = (id: string, title: string, count?: number) => (
    <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, px: 1.5, pt: 1.5, pb: 0.5 }}>
      <Typography id={id} variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </Typography>
      {count !== undefined && (
        <Typography variant="caption" color="text.secondary" sx={{ flexShrink: 0 }}>
          {countOf(count, 'table')}
        </Typography>
      )}
    </Box>
  );

  const suggestion = suggested.find((s) => s.table.name === previewed);
  const preview = previewed !== null && (
    <TablePreview
      key={previewed}
      name={previewed}
      connection={connectionOf(tables.find((t) => t.name === previewed), sources)}
      fromQuery={tables.find((t) => t.name === previewed)?.kind === 'query'}
      reason={suggestion ? datasetReason({ reasons: suggestion.reasons, attributes: suggestion.attributes, ownDataset: false }) : ''}
      state={previews[previewed]}
      onRetry={() => read(previewed)}
      headingRef={headingRef}
    />
  );
  const onPreview = isPhone && looking;

  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth="md"
      fullWidth
      fullScreen={isPhone}
      aria-labelledby={titleId}
      PaperProps={{ sx: isPhone ? undefined : { height: 'min(760px, calc(100% - 64px))' } }}
    >
      <Box sx={{ px: { xs: 2, sm: 3 }, pt: 2, pb: 1.5, borderBottom: 1, borderColor: 'divider' }}>
        <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1 }}>
          <Typography id={titleId} variant="h6" component="h2" sx={{ pt: 1, overflowWrap: 'anywhere', minWidth: 0 }}>
            Which table holds {label}?
          </Typography>
          <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44 }}>
            <CloseIcon />
          </IconButton>
        </Box>
        {!onPreview && (
          <>
            <TextField
              fullWidth
              size="small"
              autoFocus={!isPhone}
              placeholder="Find a table or a field"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={intoList}
              inputProps={{ 'aria-label': 'Find a table or a field' }}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" aria-hidden />
                  </InputAdornment>
                ),
              }}
              sx={{ mt: 1, '& .MuiInputBase-root': { minHeight: 44 } }}
            />
            {sources.length > 1 && (
              <Box role="group" aria-label="Connection" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5 }}>
                {[{ key: null, label: 'All' }, ...sources].map((s) => (
                  <Chip
                    key={s.key ?? ''}
                    label={s.label}
                    variant={source === s.key ? 'filled' : 'outlined'}
                    color={source === s.key ? 'primary' : 'default'}
                    aria-pressed={source === s.key}
                    onClick={() => setSource(s.key)}
                    sx={{ height: 44, borderRadius: 22, maxWidth: '100%' }}
                  />
                ))}
              </Box>
            )}
          </>
        )}
      </Box>

      <Box sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
        {!onPreview && (
          <Box ref={listRef} onKeyDown={move} sx={{ flex: 1, minWidth: 0, overflowY: 'auto', px: { xs: 0.5, sm: 1.5 }, pb: 1.5 }}>
            {first.length > 0 && (
              <>
                {heading(`${groupId}-suggested`, `Suggested for ${label}`)}
                <Box role="listbox" aria-labelledby={`${groupId}-suggested`}>
                  {first.map((s) => row(s.table, s))}
                </Box>
              </>
            )}
            {groups.map((g, i) => {
              const limit = shown[g.key] ?? STEP;
              const id = `${groupId}-${i}`;
              return (
                <Box key={g.key}>
                  {g.title !== null && heading(id, g.title, g.tables.length)}
                  <Box role="listbox" {...(g.title === null ? { 'aria-label': 'Tables', sx: { pt: 1 } } : { 'aria-labelledby': id })}>
                    {g.tables.slice(0, limit).map((t) => row(t))}
                  </Box>
                  {g.tables.length > limit && (
                    <Button onClick={() => setShown((prev) => ({ ...prev, [g.key]: limit + STEP }))} sx={{ minHeight: 44, mx: 0.5 }}>
                      Show more
                    </Button>
                  )}
                </Box>
              );
            })}
            {visible.length === 0 && (
              <Box role="status" sx={{ p: 2 }}>
                <Typography>{q ? 'No table here has this name' : 'There is no table to choose here'}</Typography>
                {q && (
                  <Button onClick={() => setText('')} sx={{ minHeight: 44, px: 0, mt: 0.5 }}>
                    Clear the search
                  </Button>
                )}
              </Box>
            )}
          </Box>
        )}
        {(!isPhone || onPreview) && (
          <Box sx={{ flex: 1, minWidth: 0, overflowY: 'auto', px: { xs: 2, sm: 3 }, py: 2, borderLeft: { sm: 1 }, borderColor: { sm: 'divider' } }}>
            {onPreview && (
              <Button startIcon={<BackIcon />} onClick={() => setLooking(false)} sx={{ minHeight: 44, px: 0, mb: 1 }}>
                All tables
              </Button>
            )}
            {preview || <Typography color="text.secondary">Highlight a table to see what it holds.</Typography>}
          </Box>
        )}
      </Box>

      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { sm: 'center' }, gap: 1, px: { xs: 2, sm: 3 }, py: 1.5, borderTop: 1, borderColor: 'divider', '& .MuiButton-root': { minHeight: 44 } }}>
        <Box sx={{ flex: { sm: 1 }, minWidth: 0 }}>{footerNote}</Box>
        <Box sx={{ display: 'flex', flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1 }}>
          <Button onClick={() => onChoose(null)}>Leave without data</Button>
          {(!isPhone || onPreview) && (
            <Button variant="contained" disabled={active === null} onClick={() => active !== null && onChoose(active)}>
              Use this table
            </Button>
          )}
        </Box>
      </Box>
    </Dialog>
  );
}
