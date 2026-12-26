// The four totals of the AI usage page.
import { Box } from '@mui/material';
import type { UsageSummary, UsageTotals } from '../../types/aiUsage';
import { periodDays, type UsagePeriod } from './period';
import { StatTile } from './StatTile';
import { TokenCount } from './TokenCount';

/** "12% more than the 30 days before"; null when the earlier period had no usage. */
export function changeText(total: number, previous: number, period: UsagePeriod): string | null {
  if (previous <= 0) return null;
  const days = periodDays(period);
  const before = days === 1 ? 'the day before' : `the ${days} days before`;
  const percent = Math.round(((total - previous) / previous) * 100);
  if (percent === 0) return `About the same as ${before}`;
  return `${Math.abs(percent).toLocaleString()}% ${percent > 0 ? 'more' : 'less'} than ${before}`;
}

/** "5,408 tokens per call"; undefined without calls. */
export function perCallText({ calls, totalTokens }: UsageTotals): string | undefined {
  return calls > 0 ? `${Math.round(totalTokens / calls).toLocaleString()} tokens per call` : undefined;
}

export interface UsageTilesProps {
  summary: UsageSummary;
  period: UsagePeriod;
  /** The warning level; null while it is not known. */
  warnAtPercent: number | null;
}

export function UsageTiles({ summary, period, warnAtPercent }: UsageTilesProps) {
  const { totals, capsToday } = summary;
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: 'repeat(4, minmax(0, 1fr))' }, gap: 2 }}>
      <StatTile label="Total tokens" value={<TokenCount value={totals.totalTokens} />} note={changeText(totals.totalTokens, summary.previousTotalTokens, period)} />
      <StatTile label="Model calls" value={totals.calls.toLocaleString()} note={perCallText(totals)} />
      <StatTile label="Active people" value={summary.activeUsers.toLocaleString()} note={`of ${summary.totalUsers.toLocaleString()} with an account`} />
      <StatTile
        label="At their cap today"
        value={capsToday.reached.toLocaleString()}
        note={`${capsToday.warning.toLocaleString()} more ${warnAtPercent === null ? 'near it' : `above ${warnAtPercent}%`}`}
      />
    </Box>
  );
}
