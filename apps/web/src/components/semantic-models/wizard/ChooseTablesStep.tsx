/**
 * Step 1 of "New semantic model" (#893): pick a source, then a database, then
 * tables, one screen at a time and the same on every size. The page scrolls,
 * nothing inside it does; the bar at the bottom always shows the selection and Next.
 * The selection opens as a sheet, and from `lg` it is a panel beside the screens (#894).
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Drawer, Paper, useMediaQuery, useTheme } from '@mui/material';
import { APP_BAR_HEIGHT } from '../../../ui';
import { DatabasesScreen } from './DatabasesScreen';
import { SelectedPanel } from './SelectedPanel';
import { SelectionBar } from './SelectionBar';
import { SelectionNotice } from './SelectionNotice';
import { SourcesScreen } from './SourcesScreen';
import { TablesScreen } from './TablesScreen';
import type { TablePicker } from './useTablePicker';

export interface ChooseTablesStepProps {
  picker: TablePicker;
  onNext: () => void;
  onCancel: () => void;
}

export function ChooseTablesStep({ picker, onNext, onCancel }: ChooseTablesStepProps) {
  const { place, cancelOpening } = picker;
  const beside = useMediaQuery(useTheme().breakpoints.up('lg'));
  const [reviewing, setReviewing] = useState(false);
  const review = beside ? undefined : () => setReviewing(true);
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
            review && (
              <Button color="inherit" size="small" onClick={review} sx={{ minHeight: 44 }}>
                Review
              </Button>
            )
          }
        >
          Some tables come from a connection Knecta cannot read. Remove them to go on.
        </Alert>
      )}
      {picker.saved && (
        <Alert severity="success" role="status" onClose={picker.dismissSaved} sx={{ mb: 2, overflowWrap: 'anywhere' }}>
          {picker.saved.name} was saved{picker.saved.tested && ' and tested'}.{picker.saved.kept && ' Your earlier selection is kept.'}
        </Alert>
      )}
      <Box sx={beside ? { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 340px', gap: 3, alignItems: 'start' } : undefined}>
        {/* What takes the focus scrolls clear of the bar */}
        <Box ref={screens} sx={{ minWidth: 0, '& button, & input': { scrollMarginBottom: 150 } }}>
          {place.screen === 'sources' && <SourcesScreen picker={picker} onCancel={onCancel} />}
          {place.screen === 'databases' && <DatabasesScreen key={place.connectionId} picker={picker} connectionId={place.connectionId} onCancel={onCancel} />}
          {place.screen === 'tables' && (
            <TablesScreen key={JSON.stringify([place.connectionId, place.database])} picker={picker} connectionId={place.connectionId} database={place.database} onCancel={onCancel} />
          )}
        </Box>
        {beside && (
          <Paper variant="outlined" sx={{ position: 'sticky', top: APP_BAR_HEIGHT + 16, px: 2, py: 1.5, '& button': { scrollMarginBottom: 150 } }}>
            <SelectedPanel picker={picker} />
          </Paper>
        )}
      </Box>
      <SelectionBar picker={picker} onReview={review} onNext={onNext} />
      <Drawer
        anchor="bottom"
        open={reviewing && !beside}
        onClose={() => setReviewing(false)}
        PaperProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'wizard-selected-title', sx: { maxHeight: '80%', overflow: 'hidden', borderTopLeftRadius: 16, borderTopRightRadius: 16 } }}
      >
        <Box sx={{ width: '100%', maxWidth: 'md', mx: 'auto', px: 2, pt: 1, pb: 'calc(16px + env(safe-area-inset-bottom, 0px))', display: 'flex', flexDirection: 'column', gap: 1.5, minHeight: 0 }}>
          <SelectedPanel picker={picker} onClose={() => setReviewing(false)} />
          <SelectionNotice picker={picker} />
        </Box>
      </Drawer>
    </>
  );
}
