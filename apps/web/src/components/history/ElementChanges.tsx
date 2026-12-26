// The elements of a version, or of a comparison (#1174): the list beside the
// open element. Below `md` the list opens as a sheet.
import CloseIcon from '@mui/icons-material/Close';
import FormatListBulletedIcon from '@mui/icons-material/FormatListBulleted';
import HistoryIcon from '@mui/icons-material/History';
import { Box, Button, Chip, Dialog, DialogContent, DialogTitle, IconButton, List, ListItemButton, ListItemText, Paper, Typography } from '@mui/material';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { HistoryElement, HistoryLayer } from '../../services/changeHistory';
import { useBreakpoint } from '../../ui';
import { Pager } from '../answers/Pager';
import { DiffView } from './DiffView';
import { capitalised, displayNameOf, elementSummary, usedByText } from './elementText';
import type { HistoryPaths } from './historyPaths';
import type { ElementPlace, SetElementPlace } from './useElementPlace';
import { joined, kindNoun, num } from './versionSentence';

export interface ElementChangesProps {
  layer: HistoryLayer;
  data: { items: HistoryElement[]; total: number; page: number; pageSize: number; totalPages: number };
  loading?: boolean;
  place: ElementPlace;
  onPlace: SetElementPlace;
  /** "Changed in this version". */
  title: string;
  beforeTitle: string;
  afterTitle: string;
  paths: HistoryPaths;
  /** Beside "History of this metric". */
  renderElementAction?: (element: HistoryElement) => ReactNode;
}

const nameSx = (layer: HistoryLayer) => ({ fontFamily: layer === 'model' ? 'monospace' : undefined, fontWeight: 600, overflowWrap: 'anywhere' }) as const;

function ElementList({ layer, items, title, selected, onSelect }: { layer: HistoryLayer; items: readonly HistoryElement[]; title: string; selected: HistoryElement; onSelect: (e: HistoryElement) => void }) {
  const id = useId();
  const groups = [
    { key: 'changed', title, items: items.filter((e) => !e.affectedOnly) },
    { key: 'affected', title: 'Affected, not changed', items: items.filter((e) => e.affectedOnly) },
  ].filter((g) => g.items.length > 0);
  return (
    <>
      {groups.map((g) => (
        <Box key={g.key} sx={{ '& + &': { mt: 2 } }}>
          <Typography id={`${id}-${g.key}`} variant="subtitle2" component="h2" sx={{ px: 1, mb: 0.5 }}>
            {g.title}
          </Typography>
          <List dense disablePadding aria-labelledby={`${id}-${g.key}`}>
            {g.items.map((e) => (
              <Box component="li" key={e.lineageId}>
                <ListItemButton
                  selected={e === selected}
                  aria-current={e === selected ? 'true' : undefined}
                  onClick={() => onSelect(e)}
                  sx={{ minHeight: 44, borderRadius: 1, px: 1 }}
                >
                  <ListItemText
                    primary={e.key}
                    secondary={elementSummary(e)}
                    primaryTypographyProps={{ variant: 'body2', sx: nameSx(layer) }}
                    secondaryTypographyProps={{ sx: { overflowWrap: 'anywhere' } }}
                  />
                </ListItemButton>
              </Box>
            ))}
          </List>
        </Box>
      ))}
    </>
  );
}

/** What uses the element now, whatever the version. */
function UsedBy({ element, layer }: { element: HistoryElement; layer: HistoryLayer }) {
  const used = usedByText(element, layer);
  const id = useId();
  if (!used) return null;
  const { uses, unknown } = used;
  return (
    <Paper variant="outlined" component="section" aria-labelledby={id} sx={{ p: 2 }}>
      <Typography id={id} variant="subtitle2" component="h3" sx={{ mb: 1 }}>
        Used by, today
      </Typography>
      {uses.length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {uses.map((text) => (
            <Chip key={text} size="small" variant="outlined" label={text} />
          ))}
        </Box>
      )}
      {uses.length === 0 && unknown.length === 0 && <Typography variant="body2">Nothing uses it.</Typography>}
      {unknown.length > 0 && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: uses.length > 0 ? 1 : 0 }}>
          Not known: how many {joined(unknown).join('')} use it.
        </Typography>
      )}
    </Paper>
  );
}

const CHANGE_CHIP = { added: { label: 'Added', color: 'success' }, removed: { label: 'Removed', color: 'error' } } as const;

export function ElementChanges({ layer, data, loading = false, place, onPlace, title, beforeTitle, afterTitle, paths, renderElementAction }: ElementChangesProps) {
  const { isDesktop, isPhone } = useBreakpoint();
  const [listOpen, setListOpen] = useState(false);
  const headingId = useId();
  const dialogId = useId();
  const { items, total, page, totalPages } = data;

  // A page past the end, from an old link.
  const lastPage = !loading && items.length === 0 && total > 0 && page > totalPages ? totalPages : null;
  useEffect(() => {
    if (lastPage !== null) onPlace({ page: lastPage });
  }, [lastPage, onPlace]);

  const asked = items.find((e) => e.lineageId === place.element);
  const element = asked ?? items[0];
  if (!element) return null;

  const { kind, change } = element;
  const displayName = displayNameOf(kind, element.after ?? element.before);
  const choose = (e: HistoryElement) => {
    onPlace({ element: e.lineageId });
    setListOpen(false);
  };
  const list = (
    <Box aria-busy={loading}>
      <ElementList layer={layer} items={items} title={title} selected={element} onSelect={choose} />
      {totalPages > 1 && <Pager noun="elements" list={data} disabled={loading} onPage={(to) => onPlace({ page: to })} />}
    </Box>
  );

  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '320px minmax(0, 1fr)' }, gap: 2, alignItems: 'start', opacity: loading ? 0.6 : 1 }}>
      {isDesktop ? (
        <Paper variant="outlined" component="nav" aria-label="Elements" sx={{ p: 1.5 }}>
          {list}
        </Paper>
      ) : (
        total > 1 && (
          <Button variant="outlined" startIcon={<FormatListBulletedIcon />} onClick={() => setListOpen(true)} aria-haspopup="dialog" sx={{ minHeight: 44, justifySelf: { xs: 'stretch', sm: 'start' } }}>
            All {num(total)} elements
          </Button>
        )
      )}
      {!isDesktop && (
        <Dialog open={listOpen} onClose={() => setListOpen(false)} fullScreen={isPhone} fullWidth maxWidth="sm" aria-labelledby={dialogId}>
          <DialogTitle id={dialogId} sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box component="span" sx={{ flexGrow: 1 }}>
              Elements
            </Box>
            <IconButton aria-label="Close" onClick={() => setListOpen(false)} sx={{ width: 44, height: 44 }}>
              <CloseIcon />
            </IconButton>
          </DialogTitle>
          <DialogContent>{list}</DialogContent>
        </Dialog>
      )}

      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
        {place.element && !asked && !loading && (
          <Typography variant="body2" color="text.secondary" role="status">
            The element you asked for is not on this page of the list.
          </Typography>
        )}
        <Paper variant="outlined" component="section" aria-labelledby={headingId} sx={{ p: { xs: 2, sm: 2.5 } }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1.5, mb: 2 }}>
            <Box sx={{ minWidth: 0 }}>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
                <Typography id={headingId} variant="h6" component="h2" sx={nameSx(layer)}>
                  {element.key}
                </Typography>
                {change !== 'changed' && <Chip size="small" variant="outlined" {...CHANGE_CHIP[change]} />}
              </Box>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {capitalised(kindNoun(kind))}
                {displayName && displayName !== element.key && ` · ${displayName}`}
              </Typography>
              {element.previousKey && (
                <Typography variant="body2" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
                  Renamed from{' '}
                  <Box component="span" sx={nameSx(layer)}>
                    {element.previousKey}
                  </Box>
                  {element.fields.length === 0 && '. Nothing else of it changed.'}
                </Typography>
              )}
            </Box>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              <Button variant="outlined" component={RouterLink} to={paths.element(element.lineageId)} startIcon={<HistoryIcon />} sx={{ minHeight: 44 }}>
                History of this {kindNoun(kind)}
              </Button>
              {renderElementAction?.(element)}
            </Box>
          </Box>
          {!(element.previousKey && element.fields.length === 0) && (
            <DiffView
              key={`${element.lineageId} ${beforeTitle} ${afterTitle}`}
              kind={kind}
              before={element.before}
              after={element.after}
              fields={element.fields}
              beforeTitle={beforeTitle}
              afterTitle={afterTitle}
            />
          )}
        </Paper>
        <UsedBy element={element} layer={layer} />
      </Box>
    </Box>
  );
}
