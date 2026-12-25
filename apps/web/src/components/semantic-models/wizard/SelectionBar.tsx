/** The bar of "Choose tables" (#893): what is chosen, and Next, always on screen above the phone's navigation bar. */
import { Box, Button, Paper } from '@mui/material';
import { Add as AddIcon, ArrowForward as NextIcon } from '@mui/icons-material';
import { aboveBottomBar, useBreakpoint } from '../../../ui';
import { sourcesOfSelection } from '../runs/runSources';
import type { TablePicker } from './useTablePicker';

export interface SelectionBarProps {
  picker: TablePicker;
  onReview: () => void;
  onNext: () => void;
}

const counted = (v: number, word: string) => `${v.toLocaleString('en-US')} ${v === 1 ? word : `${word}s`}`;

export function SelectionBar({ picker, onReview, onNext }: SelectionBarProps) {
  const { isPhone } = useBreakpoint();
  const { tables } = picker.selection;
  const count = tables.size;
  // Two databases of one connection are two sources, as in the model
  const sources = sourcesOfSelection(tables.values()).length;
  const full = count === 0 ? 'No tables yet' : `${counted(count, 'table')} from ${counted(sources, 'source')}`;

  return (
    <Paper
      variant="outlined"
      role="region"
      aria-label="Selection"
      sx={{
        position: 'sticky', bottom: aboveBottomBar(8), zIndex: 2, mt: 3, display: 'flex', alignItems: 'center', gap: 1, px: { xs: 1, sm: 2 }, py: 1, boxShadow: 3,
        // The gap under the bar shows the page's ground, not the list passing behind it
        '&::after': { content: '""', position: 'absolute', top: 'calc(100% + 1px)', left: -1, right: -1, height: 8, bgcolor: 'background.default' },
      }}
    >
      <Button
        variant="outlined"
        color="inherit"
        aria-haspopup="dialog"
        aria-label={`${full}. Review the selection`}
        onClick={onReview}
        startIcon={
          <Box
            component="span"
            sx={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center', minWidth: 26, height: 26, px: 0.75, borderRadius: 13, typography: 'body2', fontWeight: 600,
              ...(count > 0 ? { bgcolor: 'secondary.main', color: 'secondary.contrastText' } : { bgcolor: 'action.selected', color: 'text.primary' }),
            }}
          >
            {count.toLocaleString('en-US')}
          </Box>
        }
        sx={{ minHeight: 44, borderColor: 'divider', '& .MuiButton-startIcon > *:nth-of-type(1)': { fontSize: '0.875rem' } }}
      >
        {isPhone && count > 0 ? counted(count, 'table') : full}
      </Button>
      <Box role="status" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }}>
        {full}
      </Box>
      {!isPhone && picker.place.screen !== 'sources' && (
        <Button startIcon={<AddIcon />} onClick={picker.backToSources} sx={{ minHeight: 44 }}>
          Add from another source
        </Button>
      )}
      <Button variant="contained" endIcon={<NextIcon />} disabled={!picker.canContinue} onClick={onNext} sx={{ minHeight: 44, ml: 'auto', flexShrink: 0 }}>
        {isPhone ? 'Next' : 'Next: name and context'}
      </Button>
    </Paper>
  );
}
