/** Marks a relationship whose two datasets are in different connections (#646): words and an icon, never colour alone. */
import { Chip } from '@mui/material';
import { SyncAlt as AcrossIcon } from '@mui/icons-material';

export function AcrossConnectionsChip() {
  return <Chip size="small" variant="outlined" color="primary" icon={<AcrossIcon aria-hidden />} label="Across connections" sx={{ maxWidth: '100%' }} />;
}
