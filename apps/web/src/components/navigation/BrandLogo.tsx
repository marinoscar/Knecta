import Box from '@mui/material/Box';
import { useTheme } from '@mui/material/styles';

import { DISPLAY_FONT } from '../../theme';

/** The mark's edges on a 120-unit grid: a spine and two branches, a "K" drawn as a small knowledge graph. */
const EDGES_PATH = 'M34 24V96M34 60L86 28M34 60L86 92';

/** The leaf nodes at the end of each edge. */
const NODES: ReadonlyArray<[number, number]> = [
  [34, 24],
  [34, 96],
  [86, 28],
  [86, 92],
];

/** The Knecta mark alone: connected nodes, with the hub where they meet in the accent colour. */
export function BrandMark({ size = 28 }: { size?: number }) {
  const theme = useTheme();
  const stroke = theme.palette.primary.main;
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} aria-hidden="true" focusable="false">
      <path d={EDGES_PATH} fill="none" stroke={stroke} strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" />
      {NODES.map(([cx, cy]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={11} fill={stroke} />
      ))}
      <circle cx={34} cy={60} r={14} fill={theme.palette.secondary.main} />
    </svg>
  );
}

/** The app bar brand: the mark and the lowercase wordmark. The product name stays the accessible name. */
export function BrandLogo({ label = 'Knecta' }: { label?: string }) {
  return (
    <Box component="span" role="img" aria-label={label} sx={{ display: 'inline-flex', alignItems: 'center', gap: 1 }}>
      <BrandMark />
      <Box
        component="span"
        aria-hidden="true"
        sx={{ fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: '1.3rem', letterSpacing: '-0.02em', lineHeight: 1, color: 'text.primary' }}
      >
        knecta
      </Box>
    </Box>
  );
}
