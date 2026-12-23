import type { SxProps, Theme } from '@mui/material/styles';

/** The pill look of the section bar and the severity filters: 44 px on a phone, filled when it is the chosen one. */
export function pillSx(chosen: boolean): SxProps<Theme> {
  return {
    borderRadius: 999,
    px: 2,
    minHeight: { xs: 44, sm: 40 },
    whiteSpace: 'nowrap',
    ...(chosen ? {} : { color: 'text.primary', borderColor: 'divider' }),
  };
}
