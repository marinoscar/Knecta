import WifiOffIcon from '@mui/icons-material/WifiOff';
import { Alert, Box } from '@mui/material';
import { alpha, type SxProps, type Theme } from '@mui/material/styles';
import { type ReactNode } from 'react';

/** What every screen that polls does about it; the end of the caller's text. */
export const CATCHES_UP = 'This page tries again every few seconds and catches up by itself.';

export interface ConnectionNoticeProps {
  /** After "Connection lost.": what it means for the work on this screen. */
  children: ReactNode;
  /** For example `{ mb: 0 }` where the parent sets the space between its children. */
  sx?: SxProps<Theme>;
}

/**
 * The page could not reach Knecta for several polls in a row (`usePolling`,
 * `failing`). Amber, never red: the work itself has not failed.
 */
export function ConnectionNotice({ children, sx }: ConnectionNoticeProps) {
  return (
    <Alert
      severity="warning"
      variant="outlined"
      role="status"
      icon={<WifiOffIcon fontSize="inherit" />}
      sx={[
        { flex: 'none', mb: 2, overflowWrap: 'anywhere', color: 'text.secondary', bgcolor: (theme) => alpha(theme.palette.warning.main, 0.08) },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box component="strong" sx={{ color: 'text.primary', fontWeight: 600 }}>
        Connection lost.
      </Box>{' '}
      {children}
    </Alert>
  );
}
