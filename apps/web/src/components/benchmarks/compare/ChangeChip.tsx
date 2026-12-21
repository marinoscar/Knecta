// The change of one metric against the baseline: Better, Worse, Within noise,
// No change or Not comparable. Each has its own icon and words, so colour is
// never the only signal; within noise is neutral (never green or red).
import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import RemoveIcon from '@mui/icons-material/Remove';
import TrendingDownIcon from '@mui/icons-material/TrendingDown';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import { Chip } from '@mui/material';
import type { ElementType } from 'react';

import { CHANGE_LABEL, type ChangeKind } from './compareFormat';

const LOOK: Record<ChangeKind, { color: 'success' | 'error' | 'default'; Icon: ElementType; variant: 'filled' | 'outlined' }> = {
  better: { color: 'success', Icon: TrendingUpIcon, variant: 'filled' },
  worse: { color: 'error', Icon: TrendingDownIcon, variant: 'filled' },
  noise: { color: 'default', Icon: GraphicEqIcon, variant: 'outlined' },
  same: { color: 'default', Icon: RemoveIcon, variant: 'outlined' },
  not_comparable: { color: 'default', Icon: HelpOutlineIcon, variant: 'outlined' },
};

export function ChangeChip({ kind }: { kind: ChangeKind }) {
  const { color, Icon, variant } = LOOK[kind];
  return (
    <Chip
      size="small"
      color={color}
      variant={variant}
      icon={<Icon aria-hidden data-testid={`change-icon-${kind}`} />}
      label={CHANGE_LABEL[kind]}
      data-change={kind}
      sx={{ flexShrink: 0 }}
    />
  );
}
