/**
 * Step 1 of "New semantic model" (#893): pick a source, then a database, then
 * tables, one screen at a time and the same on every size. The page scrolls,
 * nothing inside it does; the bar at the bottom always shows the selection and Next.
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Drawer, Stack } from '@mui/material';
import { ArrowBackIosNew as BackIcon } from '@mui/icons-material';
import { DatabasesScreen } from './DatabasesScreen';
import { ScreenHeading, ScreenTop } from './ScreenTop';
import { SelectedPanel } from './SelectedPanel';
import { SelectionBar } from './SelectionBar';
import { SourcesScreen } from './SourcesScreen';
import { TablesPanel } from './TablesPanel';
import type { TablePicker } from './useTablePicker';

export interface ChooseTablesStepProps {
  picker: TablePicker;
  onNext: () => void;
  onCancel: () => void;
}

export function ChooseTablesStep({ picker, onNext, onCancel }: ChooseTablesStepProps) {
  const { place, cancelOpening } = picker;
  const [reviewing, setReviewing] = useState(false);
  const screens = useRef<HTMLDivElement>(null);

  // A source still opening when the person leaves the step does not move it behind their back
  useEffect(() => cancelOpening, [cancelOpening]);

  // Another screen starts at its top, with the focus on its heading
  const shown = useRef(place);
  useEffect(() => {
    if (shown.current === place) return;
    shown.current = place;
    window.scrollTo?.({ top: 0 });
    screens.current?.querySelector<HTMLElement>('[data-screen-heading]')?.focus({ preventScroll: true });
  }, [place]);

  return (
    <>
      {picker.unusable.length > 0 && (
        <Alert
          severity="error"
          role="alert"
          sx={{ mb: 2 }}
          action={
            <Button color="inherit" size="small" onClick={() => setReviewing(true)} sx={{ minHeight: 44 }}>
              Review
            </Button>
          }
        >
          Some tables come from a connection Knecta cannot read. Remove them to go on.
        </Alert>
      )}
      {/* What takes the focus scrolls clear of the bar */}
      <Box ref={screens} sx={{ '& button, & input': { scrollMarginBottom: 150 } }}>
        {place.screen === 'sources' && <SourcesScreen picker={picker} onCancel={onCancel} />}
        {place.screen === 'databases' && <DatabasesScreen key={place.connectionId} picker={picker} connectionId={place.connectionId} onCancel={onCancel} />}
        {place.screen === 'tables' && <TablesScreen picker={picker} connectionId={place.connectionId} database={place.database} onCancel={onCancel} />}
      </Box>
      <SelectionBar picker={picker} onReview={() => setReviewing(true)} onNext={onNext} />
      {/* TP.4 (#894) makes this the selection sheet, and a side panel on a desktop */}
      <Drawer
        anchor="bottom"
        open={reviewing}
        onClose={() => setReviewing(false)}
        PaperProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'wizard-selected-title', sx: { maxHeight: '80%', borderTopLeftRadius: 16, borderTopRightRadius: 16 } }}
      >
        <Box sx={{ width: '100%', maxWidth: 'md', mx: 'auto', p: 2, overflowY: 'auto' }}>
          <SelectedPanel picker={picker} />
        </Box>
        <Box sx={{ width: '100%', maxWidth: 'md', mx: 'auto', px: 2, py: 1 }}>
          <Button fullWidth variant="outlined" onClick={() => setReviewing(false)} sx={{ minHeight: 44 }}>
            Close
          </Button>
        </Box>
      </Drawer>
    </>
  );
}

/** Until TP.4 (#894) lists them by schema: every table of the database in one list. */
function TablesScreen({ picker, connectionId, database, onCancel }: { picker: TablePicker; connectionId: string; database: string; onCancel: () => void }) {
  const back = { size: 'small', startIcon: <BackIcon sx={{ fontSize: '0.875rem !important' }} />, sx: { minHeight: 44, overflowWrap: 'anywhere', textAlign: 'left' } } as const;
  return (
    <Stack spacing={2}>
      <Box>
        <ScreenTop onCancel={onCancel}>
          <Box role="group" aria-label="Where you are" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, ml: -0.5 }}>
            <Button {...back} aria-label={`All sources, from ${picker.nameOf(connectionId)}`} onClick={picker.backToSources}>
              {picker.nameOf(connectionId)}
            </Button>
            {picker.hasOneDatabase(connectionId) ? (
              <Box sx={{ alignSelf: 'center', typography: 'body2', fontFamily: 'monospace', color: 'text.secondary', overflowWrap: 'anywhere' }}>{database}</Box>
            ) : (
              <Button {...back} aria-label={`All databases, from ${database}`} onClick={picker.backToDatabases}>
                <Box component="span" sx={{ fontFamily: 'monospace' }}>
                  {database}
                </Box>
              </Button>
            )}
          </Box>
        </ScreenTop>
        <ScreenHeading title="Choose tables" />
      </Box>
      <TablesPanel picker={picker} />
    </Stack>
  );
}
