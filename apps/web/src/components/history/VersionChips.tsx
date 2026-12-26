// The chips of a version (#1173): what it is, and why it is kept.
import { Box, Chip, type ChipProps } from '@mui/material';

import type { HistoryMark, HistoryVersion } from '../../services/changeHistory';

const MARK: Record<HistoryMark, { label: string; color: ChipProps['color'] }> = {
  before_import: { label: 'Before import', color: 'warning' },
  before_restore: { label: 'Before restore', color: 'warning' },
  ontology_build: { label: 'Ontology built', color: 'info' },
};

/** A pin name can be long: the chip wraps it. */
const WRAPS = { maxWidth: '100%', height: 'auto', minHeight: 24, '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere', py: 0.25 } } as const;

/** Nothing for a version without one. */
export function VersionChips({ version }: { version: Pick<HistoryVersion, 'current' | 'marks' | 'pin'> }) {
  const { current, marks, pin } = version;
  if (!current && !pin && marks.length === 0) return null;
  return (
    <Box component="span" sx={{ display: 'inline-flex', flexWrap: 'wrap', gap: 0.5, minWidth: 0, maxWidth: '100%' }}>
      {current && <Chip component="span" size="small" variant="outlined" color="primary" label="Current" />}
      {marks.map((mark) => MARK[mark] && <Chip key={mark} component="span" size="small" variant="outlined" color={MARK[mark].color} label={MARK[mark].label} />)}
      {pin && <Chip component="span" size="small" variant="outlined" color="secondary" label={`Pinned: ${pin.name}`} sx={WRAPS} />}
    </Box>
  );
}
