import { Box, IconButton, Typography } from '@mui/material';
import { ChevronLeft as PreviousIcon, ChevronRight as NextIcon } from '@mui/icons-material';

export interface TablePagerProps {
  page: number;
  pageSize: number;
  /** Null while the server does not know it: `hasMore` then says whether there is a next page. */
  total: number | null;
  hasMore?: boolean;
  /** Rows on this page. */
  shown: number;
  onPage: (page: number) => void;
  /** "1–50 of 120", or "Page 1 of 3" where the range is said elsewhere. */
  label?: 'range' | 'page';
}

const n = (v: number) => v.toLocaleString('en-US');

/** "1–50" of a page. */
export function rangeOf(page: number, pageSize: number, shown: number): string {
  const first = (page - 1) * pageSize + 1;
  return `${n(first)}–${n(first + shown - 1)}`;
}

/** Previous and next page of a list the server pages. */
export function TablePager({ page, pageSize, total, hasMore = false, shown, onPage, label = 'range' }: TablePagerProps) {
  const pages = total === null ? null : Math.max(1, Math.ceil(total / pageSize));
  const [here, all] = label === 'page' ? [`Page ${n(page)}`, pages] : [rangeOf(page, pageSize, shown), total];
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
      <Typography variant="body2" color="text.secondary">
        {all === null ? here : `${here} of ${n(all)}`}
      </Typography>
      <IconButton aria-label="Previous tables" disabled={page === 1} onClick={() => onPage(page - 1)} sx={{ width: 44, height: 44 }}>
        <PreviousIcon />
      </IconButton>
      <IconButton aria-label="Next tables" disabled={pages === null ? !hasMore : page >= pages} onClick={() => onPage(page + 1)} sx={{ width: 44, height: 44 }}>
        <NextIcon />
      </IconButton>
    </Box>
  );
}
