import type { ReactNode } from 'react';
import { Box, Button, Typography } from '@mui/material';

/** The top row of a screen of "Choose tables": where it is, and Cancel, which stays in reach on every size (#890, D3). */
export function ScreenTop({ children, onCancel }: { children: ReactNode; onCancel: () => void }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', columnGap: 1 }}>
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>{children}</Box>
      <Button color="inherit" onClick={onCancel} sx={{ minHeight: 44, flexShrink: 0, color: 'text.secondary' }}>
        Cancel
      </Button>
    </Box>
  );
}

/** The heading of a screen. It takes the focus when its screen opens (`ChooseTablesStep`). */
export function ScreenHeading({ title, help }: { title: string; help?: ReactNode }) {
  return (
    <>
      <Typography component="h2" variant="h6" tabIndex={-1} data-screen-heading sx={{ fontSize: '1.375rem', lineHeight: 1.6, overflowWrap: 'anywhere', '&:focus': { outline: 'none' } }}>
        {title}
      </Typography>
      {help && <Typography color="text.secondary">{help}</Typography>}
    </>
  );
}
