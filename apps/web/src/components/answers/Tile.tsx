// A figure of the Answers screens: its name, the number and what it counts.
// With `onClick` the whole tile is a button that sets a filter.
import { CardActionArea, Paper, Typography } from '@mui/material';
import type { ReactNode } from 'react';

import { DISPLAY_FONT } from '../../theme';

export interface TileProps {
  label: string;
  value: ReactNode;
  caption?: ReactNode;
  /** More under the caption, such as the figure by group. Not for a tile that is a button. */
  children?: ReactNode;
  onClick?: () => void;
  /** The filter this tile sets is on. */
  active?: boolean;
}

export function Tile({ label, value, caption, children, onClick, active = false }: TileProps) {
  const body = (
    <>
      <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
        {label}
      </Typography>
      <Typography component="span" sx={{ display: 'block', fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: { xs: '1.5rem', sm: '1.75rem' }, lineHeight: 1.3, my: 0.5 }}>
        {value}
      </Typography>
      {caption && (
        <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
          {caption}
        </Typography>
      )}
      {children}
    </>
  );
  const padding = { p: { xs: 1.5, sm: 2 } };
  return (
    <Paper variant="outlined" role="group" aria-label={label} sx={{ minWidth: 0, borderColor: active ? 'secondary.main' : undefined, ...(onClick ? { overflow: 'hidden' } : padding) }}>
      {onClick ? (
        <CardActionArea onClick={onClick} aria-pressed={active} sx={{ ...padding, height: '100%', display: 'block' }}>
          {body}
        </CardActionArea>
      ) : (
        body
      )}
    </Paper>
  );
}

/** Four tiles in a row, two on a phone. */
export const TILE_GRID = { display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' }, gap: { xs: 1.5, sm: 2 } } as const;
