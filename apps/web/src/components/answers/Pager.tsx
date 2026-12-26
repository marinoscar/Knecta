// The foot of a list the server pages: what is shown, and the page before and
// after (docs/ux/mocks/question-usage).
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { Box, IconButton, Typography } from '@mui/material';

export interface PagerProps {
  /** What is paged, for the names of the buttons: "questions". */
  noun: string;
  list: { page: number; pageSize: number; total: number; totalPages: number; items: readonly unknown[] };
  /** After "Showing 1 to 10 of 11". */
  note?: string;
  disabled?: boolean;
  onPage: (page: number) => void;
}

const n = (value: number) => value.toLocaleString();

export function Pager({ noun, list, note, disabled = false, onPage }: PagerProps) {
  const { page, pageSize, total, totalPages, items } = list;
  const first = (page - 1) * pageSize + 1;
  const step = (label: string, to: number, off: boolean, Icon: typeof ChevronLeftIcon) => (
    <IconButton aria-label={`${label} ${noun}`} disabled={disabled || off} onClick={() => onPage(to)} sx={{ width: 44, height: 44 }}>
      <Icon />
    </IconButton>
  );
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 2, mt: 1 }}>
      <Typography variant="body2" color="text.secondary">
        Showing {n(first)} to {n(first + items.length - 1)} of {n(total)}
        {note && `. ${note}`}
      </Typography>
      {totalPages > 1 && (
        <Box component="nav" aria-label={`Pages of ${noun}`} sx={{ display: 'flex', alignItems: 'center', ml: 'auto' }}>
          {step('Previous', page - 1, page <= 1, ChevronLeftIcon)}
          <Typography variant="body2" component="span">
            Page {n(page)} of {n(totalPages)}
          </Typography>
          {step('Next', page + 1, page >= totalPages, ChevronRightIcon)}
        </Box>
      )}
    </Box>
  );
}
