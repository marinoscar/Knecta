import type { ReactNode } from 'react';
import { Typography } from '@mui/material';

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
