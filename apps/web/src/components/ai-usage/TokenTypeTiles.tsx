// One tile per token type, with its share of all tokens.
import { Box } from '@mui/material';
import type { UsageTokens } from '../../types/aiUsage';
import { StatTile } from './StatTile';
import { TokenCount } from './TokenCount';
import { TOKEN_TYPES, useTokenTypeColor } from './tokenTypes';

/** The mark of a token type: a square of its colour, beside its name. */
export function TokenTypeSwatch({ color }: { color: string }) {
  return <Box component="span" aria-hidden sx={{ width: 12, height: 12, borderRadius: 0.5, bgcolor: color, flexShrink: 0, display: 'inline-block' }} />;
}

export function TokenTypeTiles({ totals }: { totals: UsageTokens }) {
  const colorOf = useTokenTypeColor();
  return (
    <Box
      component="ul"
      aria-label="Token types"
      sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', sm: 'repeat(3, minmax(0, 1fr))', md: 'repeat(5, minmax(0, 1fr))' }, gap: 2, listStyle: 'none', p: 0, m: 0 }}
    >
      {TOKEN_TYPES.map((type) => {
        const value = totals[type.key];
        const share = totals.totalTokens > 0 ? (value / totals.totalTokens) * 100 : 0;
        return (
          <Box component="li" key={type.key} sx={{ minWidth: 0 }}>
            <StatTile
              label={
                <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <TokenTypeSwatch color={colorOf(type)} />
                  {type.label}
                </Box>
              }
              value={<TokenCount value={value} />}
              note={`${share.toFixed(1)}% of all tokens`}
            />
          </Box>
        );
      })}
    </Box>
  );
}
