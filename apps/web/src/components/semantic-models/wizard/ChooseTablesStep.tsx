/**
 * The step "Tables" of "New semantic model" (#1343, mock 04), for warehouses
 * with hundreds of databases: search first, or browse one level at a time, and
 * select many tables at once. Every list is one page of the server's; the tray
 * shows what is chosen and how it came together.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Drawer, InputAdornment, TextField, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Check as CheckIcon, Search as SearchIcon } from '@mui/icons-material';
import { APP_BAR_HEIGHT, EmptyState, ErrorBanner, ListSkeleton, useBreakpoint } from '../../../ui';
import { BrowseLevels } from './BrowseLevels';
import type { DraftSession } from './draftSession';
import { useColumnCounts } from './runSize';
import { QueriedResults } from './QueriedResults';
import { ScopeBar } from './ScopeBar';
import { SelectedPanel } from './SelectedPanel';
import { SelectionNotice } from './SelectionNotice';
import { SelectionBar, SelectionTray, TRAY_COUNT, WayChips } from './SelectionTray';
import { DocumentResults, SearchResults } from './TableResults';
import { MIN_SEARCH } from './useTableFinder';
import type { TablePicker } from './useTablePicker';
import { useTableUsage } from './useTableUsage';
import { Hint, SidePanel, StepButtons, StepPanel } from './WizardStep';

export interface ChooseTablesStepProps {
  picker: TablePicker;
  session: DraftSession;
  /** Per connection, whether this draft reads its query history (#1349). */
  queryHistory: Readonly<Record<string, boolean>>;
  onBack: () => void;
  onNext: () => void;
}

export function ChooseTablesStep({ picker, session, queryHistory, onBack, onNext }: ChooseTablesStepProps) {
  const { tree, sources, finder, setNotice } = picker;
  // A resumed draft holds no column counts, which the list of the selection shows
  useColumnCounts(picker.selection);
  const usage = useTableUsage(sources, queryHistory);
  const used = usage.within(finder.scope.connectionId);
  const { isPhone } = useBreakpoint();
  const [reviewing, setReviewing] = useState(false);
  const review = () => setReviewing(true);
  const chosen = picker.selection.tables.size;

  // What was said of an action in this step is not said again on the way back
  useEffect(() => () => setNotice(null), [setNotice]);

  // An opened schema lists its tables above the button that was pressed
  const results = useRef<HTMLDivElement>(null);
  const opened = useRef(finder.opened);
  useEffect(() => {
    if (opened.current === finder.opened) return;
    opened.current = finder.opened;
    results.current?.scrollIntoView?.({ block: 'start' });
    results.current?.focus({ preventScroll: true });
  }, [finder.opened]);

  return (
    <>
      {picker.unusable.length > 0 && (
        <Alert
          severity="error"
          role="alert"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={review} sx={{ minHeight: 44 }}>
              Review
            </Button>
          }
        >
          Some tables come from a connection Knecta cannot read. Remove them to go on.
        </Alert>
      )}
      <StepPanel
        label="Tables"
        help={
          <SidePanel title="Finding tables">
            <Hint term="Search">by table, schema or database name, then narrow by connection and database.</Hint>
            <Hint term="Select many at once:">everything a search finds, or a whole schema.</Hint>
            <Hint term="Browse">one level at a time. Long lists filter as you type.</Hint>
          </SidePanel>
        }
      >
        <ErrorBanner error={tree.error} onRetry={() => void tree.reload()} retryLabel="Try again" />
        {tree.status === 'loading' && <ListSkeleton rows={4} />}
        {tree.status === 'ready' && sources.length === 0 && (
          <EmptyState
            // One that is chosen may be deleted, or of a type Knecta cannot list
            title={picker.lost.length > 0 ? 'No chosen connection can be listed' : 'No connection is chosen'}
            body={picker.lost.length > 0 ? 'Choose another one to see its tables.' : 'Choose one to see its tables.'}
            action={{ key: 'connections', label: 'Choose connections', onClick: onBack }}
          />
        )}
        {sources.length > 0 && (
          <>
            <CatalogLine picker={picker} />
            <TextField
              fullWidth
              type="search"
              placeholder={isPhone ? 'Table, schema or database' : 'Search by table, schema or database name'}
              value={finder.typed}
              onChange={(e) => finder.setTyped(e.target.value)}
              inputProps={{ 'aria-label': 'Search tables', maxLength: 200 }}
              InputProps={{
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon aria-hidden />
                  </InputAdornment>
                ),
              }}
            />
            <ScopeBar picker={picker} used={used} />
            <Box ref={results} role="region" aria-label="Results" tabIndex={-1} sx={{ minWidth: 0, scrollMarginTop: APP_BAR_HEIGHT + 16, '&:focus': { outline: 'none' } }}>
              {finder.documents ? (
                <DocumentResults picker={picker} session={session} usage={usage} />
              ) : finder.queried && used.length > 0 ? (
                <QueriedResults picker={picker} usage={usage} />
              ) : finder.filter ? (
                <SearchResults picker={picker} filter={finder.filter} usage={usage} />
              ) : (
                <Typography role="status" variant="body2" color="text.secondary">
                  {finder.settling ? 'Searching...' : `Type at least ${MIN_SEARCH} characters to search, or browse below.`}
                </Typography>
              )}
            </Box>
            <BrowseLevels picker={picker} />
          </>
        )}
        {!isPhone && <SelectionTray picker={picker} onOpen={review} />}
      </StepPanel>
      {isPhone && <SelectionBar picker={picker} onOpen={review} />}
      <StepButtons onBack={onBack} next="Next: generate" disabled={!picker.canContinue || picker.many.adding} describedBy={chosen === 0 ? TRAY_COUNT : undefined} onNext={onNext} />
      <Drawer
        anchor="bottom"
        open={reviewing}
        onClose={() => setReviewing(false)}
        PaperProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'wizard-selected-title', sx: { maxHeight: '80%', overflow: 'hidden', borderTopLeftRadius: 16, borderTopRightRadius: 16 } }}
      >
        <Box sx={{ width: '100%', maxWidth: 'md', mx: 'auto', px: 2, pt: 1, pb: 'calc(16px + env(safe-area-inset-bottom, 0px))', display: 'flex', flexDirection: 'column', gap: 1.5, minHeight: 0 }}>
          <SelectedPanel picker={picker} onClose={() => setReviewing(false)}>
            <WayChips picker={picker} />
          </SelectedPanel>
          <SelectionNotice picker={picker} />
        </Box>
      </Drawer>
    </>
  );
}

/** Where the lists come from, with how many databases there are once every connection told. */
function CatalogLine({ picker: { sources, finder } }: { picker: TablePicker }) {
  const counts = sources.map((c) => finder.databaseCounts[c.id]);
  const databases = counts.reduce<number>((sum, v) => sum + (v ?? 0), 0);
  const known = !counts.includes(undefined as never);
  const n = (v: number, one: string) => `${v.toLocaleString('en-US')} ${v === 1 ? one : `${one}s`}`;
  return (
    <Box sx={{ display: 'flex', gap: 1, p: 1.5, borderRadius: 1, bgcolor: (t) => alpha(t.palette.primary.main, 0.08) }}>
      <CheckIcon fontSize="small" color="success" aria-hidden />
      <Typography variant="body2" color="text.secondary">
        Search is run by the warehouse on its own catalog.{' '}
        <Box component="strong" sx={{ color: 'text.primary', fontWeight: 600 }}>
          {n(sources.length, 'connection')}
        </Box>
        {known && `, ${n(databases, 'database')}`}. Knecta stores no copy of your catalog.
      </Typography>
    </Box>
  );
}
