/** The first screen of "Choose tables" (#893): one card per connection. A problem of one is said on its card and stops no other. */
import { useState, type ReactNode } from 'react';
import { Box, Button, Card, CardActionArea, CircularProgress, Paper, Skeleton, Typography } from '@mui/material';
import { Add as AddIcon, ChevronRight as OpenIcon, FolderOutlined as FilesIcon, StorageOutlined as WarehouseIcon } from '@mui/icons-material';
import { testNewConnection } from '../../../services/api';
import { catalogReasonText, type CatalogConnection } from '../../../services/catalog';
import type { CreateConnectionPayload } from '../../../types';
import { EmptyState, ErrorBanner } from '../../../ui';
import { ConnectionDialog } from '../../connections/ConnectionDialog';
import { ScreenHeading, ScreenTop } from './ScreenTop';
import { SelectedChip } from './SelectedChip';
import type { TablePicker } from './useTablePicker';

const GRID = { display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(3, minmax(0, 1fr))' }, m: 0, p: 0, listStyle: 'none' };
/** Tall enough for a count under the type, so choosing tables does not move the cards. */
const CARD_HEIGHT = { xs: 88, sm: 104 };

export function SourcesScreen({ picker, onCancel }: { picker: TablePicker; onCancel: () => void }) {
  const { tree, canAddConnection } = picker;
  const [adding, setAdding] = useState(false);
  const add = () => {
    // A source still opening would take the dialog away
    picker.cancelOpening();
    setAdding(true);
  };
  const none = tree.status === 'ready' && tree.connections.length === 0;

  return (
    <Box component="section" aria-label="Sources" sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <ScreenTop onCancel={onCancel}>
        <ScreenHeading title="Where are the tables?" help="Pick a source. You can add tables from more sources afterwards." />
      </ScreenTop>
      <ErrorBanner error={tree.error} onRetry={() => void tree.reload()} retryLabel="Try again" />
      {tree.status === 'loading' && (
        <Box role="status" aria-label="Loading the sources" sx={GRID}>
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} variant="rounded" sx={{ height: CARD_HEIGHT }} />
          ))}
        </Box>
      )}
      {none && (
        <Paper variant="outlined">
          <EmptyState
            title="There are no connections yet"
            body={canAddConnection ? 'Add one to choose its tables. It takes a host, a login and a test.' : 'Ask an administrator to add one.'}
            action={{ key: 'new', label: 'New connection', Icon: AddIcon, hidden: !canAddConnection, onClick: add }}
          />
        </Paper>
      )}
      {tree.connections.length > 0 && (
        <Box component="ul" role="list" aria-label="Sources" sx={GRID}>
          {tree.connections.map((c) => (
            <Box component="li" key={c.id} sx={{ minWidth: 0 }}>
              <SourceCard connection={c} picker={picker} />
            </Box>
          ))}
        </Box>
      )}
      {canAddConnection && !none && tree.status !== 'loading' && (
        <Button startIcon={<AddIcon />} onClick={add} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
          New connection
        </Button>
      )}
      {canAddConnection && <ConnectionDialog open={adding} onClose={() => setAdding(false)} onSave={(data) => picker.addConnection(data as CreateConnectionPayload)} onTestNew={testNewConnection} />}
    </Box>
  );
}

function SourceCard({ connection: c, picker }: { connection: CatalogConnection; picker: TablePicker }) {
  const listable = c.capabilities.discovery;
  const level = picker.tree.databases[c.id];
  const opening = picker.opening === c.id;
  const chosen = picker.selection.counts.get(c.id) ?? 0;
  const test = picker.tests[c.id];
  const untested = listable && picker.needsTest(c.id);

  const facts = [picker.typeLabelOf(c)];
  if (opening) facts.push('reading its databases...');
  else if (level?.status === 'ready' && level.items.length > 0) {
    const unit = c.kind === 'files' ? 'bucket' : 'database';
    facts.push(`${level.items.length.toLocaleString('en-US')} ${level.items.length === 1 ? unit : `${unit}s`}`);
  }

  let testNote: string | null = null;
  if (test?.state === 'testing') testNote = 'Testing the connection...';
  else if (test?.state === 'failed') testNote = `The last test failed${test.message ? `: ${test.message}` : '.'}`;
  else if (untested) testNote = 'Not tested. A run needs a tested connection.';
  let listNote: string | null = null;
  if (level?.status === 'error') listNote = level.message;
  else if (level?.status === 'ready' && level.items.length === 0) listNote = `No ${c.kind === 'files' ? 'bucket' : 'database'} is visible. The connection's user needs access to one.`;

  const Icon = c.kind === 'files' ? FilesIcon : WarehouseIcon;
  const face = (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1.5, width: '100%', p: 2 }}>
      <Box aria-hidden sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 40, height: 40, flexShrink: 0, borderRadius: 1, bgcolor: 'background.default', color: 'primary.main', opacity: listable ? 1 : 0.6 }}>
        <Icon fontSize="small" />
      </Box>
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <Typography component="span" variant="subtitle1" sx={{ display: 'block', fontWeight: 600, lineHeight: 1.4, overflowWrap: 'anywhere', opacity: listable ? 1 : 0.6 }}>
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
        {!listable && (
          <Typography component="span" variant="body2" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
            {catalogReasonText('no_discovery')}.
          </Typography>
        )}
      </Box>
      {listable && (
        <Box aria-hidden sx={{ display: 'flex', alignItems: 'center', height: 40, color: 'text.secondary' }}>
          {opening ? <CircularProgress size={20} /> : <OpenIcon fontSize="small" />}
        </Box>
      )}
    </Box>
  );

  return (
    <Card variant="outlined" sx={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: CARD_HEIGHT, ...(listable ? { '&:hover': { borderColor: 'primary.main' } } : {}) }}>
      {listable ? (
        <CardActionArea
          aria-label={[c.name, ...facts, chosen > 0 ? `${chosen.toLocaleString('en-US')} selected` : null].filter(Boolean).join(', ')}
          aria-busy={opening}
          onClick={() => picker.openSource(c.id)}
          sx={{ flex: '1 0 auto', display: 'flex', alignItems: 'flex-start', '&.Mui-focusVisible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 } }}
        >
          {face}
        </CardActionArea>
      ) : (
        <Box role="group" aria-disabled="true" aria-label={c.name}>
          {face}
        </Box>
      )}
      {testNote && (
        <Problem
          tone={test?.state === 'failed' ? 'error.main' : 'text.secondary'}
          action={picker.canTest && { label: test?.state === 'failed' ? 'Test again' : 'Test it', name: c.name, busy: test?.state === 'testing', onClick: () => void picker.test(c.id) }}
        >
          {testNote}
        </Problem>
      )}
      {listNote && (
        <Problem tone="error.main" action={{ label: 'Try again', name: c.name, busy: false, onClick: () => picker.openSource(c.id) }}>
          {listNote}
        </Problem>
      )}
    </Card>
  );
}

interface ProblemAction {
  label: string;
  /** Whose problem it is, for a screen reader. */
  name: string;
  busy: boolean;
  onClick: () => void;
}

/** What is wrong with a source, under its button: a button holds no other button. */
function Problem({ tone, action, children }: { tone: string; action: ProblemAction | false; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, px: 2, pb: 1, mt: -1, minWidth: 0 }}>
      <Typography role="status" variant="body2" sx={{ flex: '1 1 160px', minWidth: 0, color: tone, overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
      {action && (
        <Button size="small" disabled={action.busy} aria-label={`${action.label}: ${action.name}`} onClick={action.onClick} sx={{ minHeight: 44, flexShrink: 0 }}>
          {action.label}
        </Button>
      )}
    </Box>
  );
}
