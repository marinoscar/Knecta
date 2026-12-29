/** The first screen of "Tables" (#893): one card per chosen connection (#1340). A problem of one is said on its card and stops no other. */
import { Box, Card, CardActionArea, CircularProgress, Paper, Skeleton, Typography } from '@mui/material';
import { ChevronRight as OpenIcon, FolderOutlined as FilesIcon, StorageOutlined as WarehouseIcon } from '@mui/icons-material';
import type { CatalogConnection } from '../../../services/catalog';
import { EmptyState, ErrorBanner } from '../../../ui';
import { FindTable } from './FindTable';
import { ScreenHeading } from './ScreenHeading';
import { SelectedChip } from './SelectedChip';
import { SourceProblem, TestProblem } from './SourceProblem';
import type { TablePicker } from './useTablePicker';

const GRID = { display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' }, m: 0, p: 0, listStyle: 'none' };
/** Tall enough for a count under the type, so choosing tables does not move the cards. */
const CARD_HEIGHT = { xs: 88, sm: 104 };
const FOCUSED = { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 };

export function SourcesScreen({ picker, onChangeConnections }: { picker: TablePicker; onChangeConnections: () => void }) {
  const { tree, sources } = picker;

  return (
    <Box component="section" aria-label="Sources" sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <ScreenHeading title="Where are the tables?" help={sources.length > 1 ? 'Pick a source. You can add tables from the others afterwards.' : undefined} />
      <ErrorBanner error={tree.error} onRetry={() => void tree.reload()} retryLabel="Try again" />
      {tree.status === 'loading' && (
        <Box role="status" aria-label="Loading the sources" sx={GRID}>
          {Array.from({ length: Math.max(1, picker.connectionIds.length) }, (_, i) => (
            <Skeleton key={i} variant="rounded" sx={{ height: CARD_HEIGHT }} />
          ))}
        </Box>
      )}
      {tree.status === 'ready' && sources.length === 0 && (
        <Paper variant="outlined">
          <EmptyState title="No connection is chosen" body="Choose one to see its tables." action={{ key: 'connections', label: 'Choose connections', onClick: onChangeConnections }} />
        </Paper>
      )}
      {sources.length > 0 && (
        <Box component="ul" role="list" aria-label="Sources" sx={GRID}>
          {sources.map((c) => (
            <Box component="li" key={c.id} sx={{ minWidth: 0 }}>
              <SourceCard connection={c} picker={picker} />
            </Box>
          ))}
        </Box>
      )}
      <FindTable picker={picker} />
    </Box>
  );
}

function SourceCard({ connection: c, picker }: { connection: CatalogConnection; picker: TablePicker }) {
  const level = picker.tree.databases[c.id];
  const opening = picker.opening === c.id;
  const chosen = picker.selection.counts.get(c.id) ?? 0;

  const facts = [picker.typeLabelOf(c)];
  if (opening) facts.push('reading its databases...');
  else if (level?.status === 'ready' && level.items.length > 0) {
    const unit = c.kind === 'files' ? 'bucket' : 'database';
    facts.push(`${level.items.length.toLocaleString('en-US')} ${level.items.length === 1 ? unit : `${unit}s`}`);
  }

  let listNote: string | null = null;
  if (level?.status === 'error') listNote = level.message;
  else if (level?.status === 'ready' && level.items.length === 0) listNote = `No ${c.kind === 'files' ? 'bucket' : 'database'} is visible. The connection's user needs access to one.`;

  const Icon = c.kind === 'files' ? FilesIcon : WarehouseIcon;
  const face = (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, width: '100%', p: 2 }}>
      <Box aria-hidden sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 40, height: 40, flexShrink: 0, borderRadius: 1, bgcolor: 'background.default', color: 'primary.main' }}>
        <Icon fontSize="small" />
      </Box>
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <Typography component="span" variant="subtitle1" sx={{ display: 'block', fontWeight: 600, lineHeight: 1.4, overflowWrap: 'anywhere' }}>
          {c.name}
        </Typography>
        <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
          {facts.join(' · ')}
        </Typography>
        {chosen > 0 && (
          <Box component="span" sx={{ display: 'block', mt: 0.5 }}>
            <SelectedChip count={chosen} />
          </Box>
        )}
      </Box>
      <Box aria-hidden sx={{ display: 'flex', alignItems: 'center', height: 40, color: 'text.secondary' }}>
        {opening ? <CircularProgress size={20} /> : <OpenIcon fontSize="small" />}
      </Box>
    </Box>
  );

  return (
    <Card variant="outlined" sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: CARD_HEIGHT, '&:hover': { borderColor: 'primary.main' } }}>
      <CardActionArea
        aria-label={[c.name, ...facts, chosen > 0 ? `${chosen.toLocaleString('en-US')} selected` : null].filter(Boolean).join(', ')}
        aria-busy={opening}
        onClick={() => picker.openSource(c.id)}
        sx={{ flex: '1 0 auto', display: 'flex', alignItems: 'flex-start', '&.Mui-focusVisible': FOCUSED }}
      >
        {face}
      </CardActionArea>
      <TestProblem connection={c} picker={picker} />
      {listNote && (
        <SourceProblem tone="error.main" action={{ label: 'Try again', name: c.name, busy: false, onClick: () => picker.openSource(c.id) }}>
          {listNote}
        </SourceProblem>
      )}
    </Card>
  );
}
