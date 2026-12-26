// A token count: compact on screen, the full number for a pointer and a screen reader.
import { Box, type SxProps, type Theme } from '@mui/material';
import { formatTokens } from '../../utils/formatTokens';

export function TokenCount({ value, sx }: { value: number; sx?: SxProps<Theme> }) {
  const short = formatTokens(value);
  const full = value.toLocaleString();
  return (
    // An aria-label needs a role: a bare span may not have one.
    <Box component="span" sx={sx} {...(short === full ? {} : { role: 'img', title: full, 'aria-label': full })}>
      {short}
    </Box>
  );
}
