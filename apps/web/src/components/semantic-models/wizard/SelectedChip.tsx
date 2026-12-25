import { Chip } from '@mui/material';
import { alpha } from '@mui/material/styles';

/** "5 selected", on what holds chosen tables. */
export function SelectedChip({ count }: { count: number }) {
  return (
    <Chip
      size="small"
      label={`${count.toLocaleString('en-US')} selected`}
      sx={{ fontWeight: 600, bgcolor: (t) => alpha(t.palette.secondary.main, 0.16), color: (t) => (t.palette.mode === 'light' ? t.palette.secondary.dark : t.palette.secondary.main) }}
    />
  );
}
