/** Step 1 of "New semantic model" (#641): browse every connection, search across them, tick tables. */
import { useState } from 'react';
import { Box, Button, Paper, Tab, Tabs } from '@mui/material';
import { ArrowForward as NextIcon } from '@mui/icons-material';
import { aboveBottomBar, useBreakpoint } from '../../../ui';
import { ConnectionsPanel } from './ConnectionsPanel';
import { SelectedPanel } from './SelectedPanel';
import { TablesPanel } from './TablesPanel';
import type { TablePicker } from './useTablePicker';

export interface ChooseTablesStepProps {
  picker: TablePicker;
  onNext: () => void;
  onCancel: () => void;
}

const TABS = ['Browse', 'Tables', 'Selected'] as const;

export function ChooseTablesStep({ picker, onNext, onCancel }: ChooseTablesStepProps) {
  const { isPhone } = useBreakpoint();
  const [tab, setTab] = useState(0);
  const count = picker.selection.tables.size;
  const next = (
    <Button variant="contained" endIcon={<NextIcon />} disabled={!picker.canContinue} onClick={onNext} sx={{ minHeight: 44 }}>
      {isPhone ? 'Next' : 'Next: name and context'}
    </Button>
  );
  const panel = { p: { xs: 1.5, sm: 2 }, minWidth: 0 };

  if (isPhone) {
    return (
      <>
        <Tabs value={tab} onChange={(_e, v: number) => setTab(v)} variant="fullWidth" aria-label="Choose tables" sx={{ mb: 1.5, borderBottom: 1, borderColor: 'divider' }}>
          {TABS.map((label, i) => (
            <Tab key={label} id={`wizard-tab-${i}`} aria-controls={i === tab ? `wizard-tabpanel-${i}` : undefined} label={i === 2 && count > 0 ? `${label} (${count.toLocaleString('en-US')})` : label} sx={{ minHeight: 48, px: 0.5, whiteSpace: 'nowrap', textTransform: 'none' }} />
          ))}
        </Tabs>
        <Paper variant="outlined" role="tabpanel" id={`wizard-tabpanel-${tab}`} aria-labelledby={`wizard-tab-${tab}`} sx={{ ...panel, mb: 2 }}>
          {tab === 0 ? <ConnectionsPanel picker={picker} /> : tab === 1 ? <TablesPanel picker={picker} /> : <SelectedPanel picker={picker} />}
        </Paper>
        <Paper
          elevation={3}
          role="region"
          aria-label="Selection"
          sx={{ position: 'sticky', bottom: aboveBottomBar(8), zIndex: 2, display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 1 }}
        >
          <Button color="inherit" onClick={onCancel} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Box role="status" sx={{ flex: '1 1 0', minWidth: 0, typography: 'body2', textAlign: 'right' }}>
            {count.toLocaleString('en-US')} {count === 1 ? 'table' : 'tables'}
          </Box>
          {next}
        </Paper>
      </>
    );
  }

  return (
    <>
      <Box sx={{ display: 'grid', gap: 2, alignItems: 'start', gridTemplateColumns: { sm: 'minmax(0, 1fr)', lg: '264px minmax(0, 1fr) 264px' } }}>
        <Paper variant="outlined" sx={panel}>
          <ConnectionsPanel picker={picker} />
        </Paper>
        <Paper variant="outlined" sx={panel}>
          <TablesPanel picker={picker} />
        </Paper>
        <Paper variant="outlined" sx={panel}>
          <SelectedPanel picker={picker} />
        </Paper>
      </Box>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', mt: 3 }}>
        <Button onClick={onCancel} sx={{ minHeight: 44 }}>
          Cancel
        </Button>
        {next}
      </Box>
    </>
  );
}
