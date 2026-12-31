/** How sure a suggestion is, or that the person chose. */
import { Chip } from '@mui/material';

import type { MatchStrength } from '../../../services/connectData';
import { OWN_CHOICE, STRENGTH } from './connectText';

export function StrengthChip({ strength, own = false }: { strength: MatchStrength; own?: boolean }) {
  const { label, color } = STRENGTH[strength];
  return <Chip size="small" variant="outlined" color={own ? 'primary' : color} label={own ? OWN_CHOICE : label} />;
}
