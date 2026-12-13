import { Chip, Stack, Tooltip } from '@mui/material';

import { scopeLabel, scopeShortLabel } from './scopes';

/** The scopes of a grant as small chips; the full label is the tooltip and the accessible name. */
export function ScopeChips({ scopes }: { scopes: readonly string[] }) {
  return (
    <Stack direction="row" spacing={0.5} useFlexGap sx={{ flexWrap: 'wrap' }}>
      {scopes.map((scope) => (
        <Tooltip key={scope} title={scopeLabel(scope)}>
          <Chip size="small" variant="outlined" label={scopeShortLabel(scope)} aria-label={scopeLabel(scope)} />
        </Tooltip>
      ))}
    </Stack>
  );
}
