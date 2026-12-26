// A breakdown of tokens: one row per item with its total and a bar relative
// to the largest one. The numbers are text, so the bars are decoration.
import { Box, Stack, Typography } from '@mui/material';
import { TokenCount } from './TokenCount';

export interface BreakdownRow {
  key: string;
  label: string;
  /** Quieter words after the label ("OpenAI"). */
  note?: string;
  value: number;
}

export interface UsageBreakdownBarsProps {
  /** Largest first. */
  rows: readonly BreakdownRow[];
  /** Names the list ("By feature"). */
  'aria-label': string;
  /** A line under the rows. */
  footnote?: string;
}

export function UsageBreakdownBars({ rows, footnote, ...rest }: UsageBreakdownBarsProps) {
  const largest = Math.max(0, ...rows.map((row) => row.value));
  return (
    <>
      <Stack component="ul" aria-label={rest['aria-label']} spacing={2} sx={{ listStyle: 'none', p: 0, m: 0 }}>
        {rows.map((row) => (
          <Box component="li" key={row.key} sx={{ minWidth: 0 }}>
            <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between', alignItems: 'baseline', mb: 0.5 }}>
              <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {row.label}
                {row.note && (
                  <Typography component="span" variant="caption" color="text.secondary">
                    {` · ${row.note}`}
                  </Typography>
                )}
              </Typography>
              <Typography variant="body2" sx={{ flexShrink: 0 }}>
                <TokenCount value={row.value} />
              </Typography>
            </Stack>
            <Box aria-hidden sx={{ height: 8, bgcolor: 'divider', borderRadius: 0.5, overflow: 'hidden' }}>
              <Box sx={{ height: '100%', bgcolor: 'primary.main' }} style={{ width: `${largest > 0 ? (row.value / largest) * 100 : 0}%` }} />
            </Box>
          </Box>
        ))}
      </Stack>
      {footnote && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          {footnote}
        </Typography>
      )}
    </>
  );
}
