/** The second screen of "Choose tables" (#893): the databases of one connection. Skipped when there is one (`openSource`). */
import { useState } from 'react';
import { Alert, Box, Button, ButtonBase, Chip, Paper, TextField, Typography } from '@mui/material';
import { ArrowBackIosNew as BackIcon, ChevronRight as OpenIcon } from '@mui/icons-material';
import { listingReasonText } from '../../../services/catalog';
import { EmptyState, ErrorBanner, ListSkeleton } from '../../../ui';
import { ScreenHeading, ScreenTop } from './ScreenTop';
import { SelectedChip } from './SelectedChip';
import { databaseKey } from './useCatalogTree';
import type { TablePicker } from './useTablePicker';

/** From this many databases on, a box filters them. */
const FILTER_FROM = 8;

export function DatabasesScreen({ picker, connectionId, onCancel }: { picker: TablePicker; connectionId: string; onCancel: () => void }) {
  const [filter, setFilter] = useState('');
  const files = picker.connectionOf(connectionId)?.kind === 'files';
  const [one, several] = files ? ['bucket', 'buckets'] : ['database', 'databases'];
  const level = picker.tree.databases[connectionId];
  const retry = () => picker.tree.retry(connectionId);

  const ready = level?.status === 'ready' ? level : null;
  const items = ready?.items ?? [];
  const word = filter.trim().toLowerCase();
  const filterable = items.length >= FILTER_FROM;
  const shown = filterable && word ? items.filter((d) => d.name.toLowerCase().includes(word)) : items;
  const saved = items.find((d) => d.default)?.name;
  const savedOnly = ready?.listing.status === 'saved_only';
  const help = [
    !savedOnly && items.length > 0 && `This login can read ${items.length.toLocaleString('en-US')} ${items.length === 1 ? one : several}.`,
    !savedOnly && saved && `The connection opens on ${saved} by default.`,
  ].filter(Boolean);

  return (
    <Box component="section" aria-label={files ? 'Buckets' : 'Databases'} sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box>
        <ScreenTop onCancel={onCancel}>
          <Button startIcon={<BackIcon sx={{ fontSize: '0.875rem !important' }} />} onClick={picker.backToSources} sx={{ minHeight: 44, ml: -1 }}>
            All sources
          </Button>
        </ScreenTop>
        <ScreenHeading title={`${picker.nameOf(connectionId)}: choose a ${one}`} help={help.join(' ')} />
      </Box>
      {savedOnly && (
        <Alert
          severity="warning"
          role="status"
          action={
            <Button color="inherit" size="small" onClick={retry} sx={{ minHeight: 44, whiteSpace: 'nowrap' }}>
              Try again
            </Button>
          }
        >
          Only the saved {one} could be listed: {listingReasonText(ready.listing.reason)}.
        </Alert>
      )}
      {(!level || level.status === 'loading') && <ListSkeleton rows={6} />}
      {level?.status === 'error' && <ErrorBanner error={level.message} onRetry={retry} retryLabel="Try again" />}
      {ready && items.length === 0 && <EmptyState title={`No ${one} is visible`} body="The connection's user needs access to one." action={{ key: 'again', label: 'Try again', onClick: retry }} />}
      {filterable && (
        <TextField
          fullWidth
          label={`Filter ${several}`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          InputLabelProps={{ shrink: true }}
          placeholder="Part of a name"
        />
      )}
      {shown.length > 0 && (
        <Paper variant="outlined" component="ul" role="list" aria-label={files ? 'Buckets' : 'Databases'} sx={{ m: 0, p: 0, listStyle: 'none', overflow: 'hidden' }}>
          {shown.map((d) => {
            const chosen = picker.selection.counts.get(databaseKey(connectionId, d.name)) ?? 0;
            return (
              <Box component="li" key={d.name} sx={{ '& + &': { borderTop: 1, borderColor: 'divider' } }}>
                <ButtonBase
                  aria-label={[d.name, d.default && 'default', chosen > 0 && `${chosen.toLocaleString('en-US')} selected`].filter(Boolean).join(', ')}
                  onClick={() => picker.openDatabase(connectionId, d.name)}
                  sx={{
                    width: '100%', minHeight: 52, px: 2, py: 1, gap: 1.5, justifyContent: 'flex-start', textAlign: 'left',
                    '&:hover': { bgcolor: 'action.hover' },
                    '&.Mui-focusVisible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 },
                  }}
                >
                  <Typography component="span" sx={{ fontFamily: 'monospace', minWidth: 0, overflowWrap: 'anywhere' }}>
                    {d.name}
                  </Typography>
                  {d.default && <Chip size="small" variant="outlined" label="default" sx={{ color: 'text.secondary' }} />}
                  {chosen > 0 && <SelectedChip count={chosen} />}
                  <OpenIcon aria-hidden fontSize="small" sx={{ ml: 'auto', color: 'text.secondary' }} />
                </ButtonBase>
              </Box>
            );
          })}
        </Paper>
      )}
      {filterable && shown.length === 0 && (
        <Typography role="status" color="text.secondary">
          No {one} matches the filter.
        </Typography>
      )}
    </Box>
  );
}
