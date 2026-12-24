import { Chip } from '@mui/material';
import { StorageOutlined as ConnectionIcon } from '@mui/icons-material';
import { useConnectionName } from './ConnectionNames';

/** Names shown before the rest is counted. */
const SHOWN = 3;

/** The connections an answer read, when it read more than one (#649). Wraps on a phone. */
export function ConnectionsChip({ sourceKeys }: { sourceKeys: readonly string[] }) {
  const nameOf = useConnectionName();
  if (sourceKeys.length < 2) return null;
  const names = sourceKeys.map(nameOf);
  const rest = names.length - SHOWN;
  return (
    <Chip
      size="small"
      variant="outlined"
      icon={<ConnectionIcon aria-hidden />}
      data-testid="connections-read"
      label={`${names.length} connections: ${names.slice(0, SHOWN).join(', ')}${rest > 0 ? ` and ${rest} more` : ''}`}
      sx={{ height: 'auto', minHeight: 24, maxWidth: '100%', '& .MuiChip-label': { whiteSpace: 'normal', overflowWrap: 'anywhere', py: 0.25 } }}
    />
  );
}
