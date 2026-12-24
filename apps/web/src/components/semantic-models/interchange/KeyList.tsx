/** Element keys of an import as chips, at most 50, the rest counted (SMQ.15). */
import type { ReactNode } from 'react';
import { Box, Chip } from '@mui/material';

const MAX_KEYS = 50;

export function KeyList({ title, keys, color }: { title: ReactNode; keys: string[]; color: 'success' | 'info' | 'error' | 'default' }) {
  if (keys.length === 0) return null;
  return (
    <Box sx={{ mt: 1 }}>
      {title}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
        {keys.slice(0, MAX_KEYS).map((k) => (
          <Chip key={k} label={k} size="small" color={color} variant="outlined" sx={{ maxWidth: '100%' }} />
        ))}
        {keys.length > MAX_KEYS && <Chip size="small" label={`and ${(keys.length - MAX_KEYS).toLocaleString('en-US')} more`} />}
      </Box>
    </Box>
  );
}
