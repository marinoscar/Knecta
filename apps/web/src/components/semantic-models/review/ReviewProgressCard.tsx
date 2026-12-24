/**
 * Review progress of a semantic model (SMQ.11 shell): reviewed over total,
 * and chips for what waits ("need review"), what the checks rejected and the
 * tables the last run could not generate. Counts come from
 * `GET /elements/summary` and `lastRun`; nothing is recomputed here.
 */
import { Box, Chip, LinearProgress, Paper, Skeleton, Typography } from '@mui/material';
import { ErrorOutline as FailedIcon, HourglassEmpty as WaitingIcon, TableChart as TableIcon } from '@mui/icons-material';
import type { ElementSummaryCounts } from '../../../services/semanticModelElements';
import type { SemanticModelLastRun } from '../../../types';
import { failedCountWords } from '../queryEntries';

export interface ReviewProgressCardProps {
  summary: ElementSummaryCounts | null;
  lastRun?: SemanticModelLastRun | null;
  /** The summary could not be loaded. */
  error?: string | null;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export function ReviewProgressCard({ summary, lastRun, error }: ReviewProgressCardProps) {
  const failedTables = lastRun?.failedTables.length ?? 0;
  const reviewed = summary ? summary.accepted + summary.rejected : 0;
  const total = summary?.total ?? 0;
  const value = total > 0 ? Math.round((reviewed / total) * 100) : 0;

  return (
    <Paper variant="outlined" component="section" aria-label="Review progress" sx={{ p: { xs: 2, sm: 2.5 }, mb: 2, display: 'flex', flexWrap: 'wrap', gap: 2, alignItems: 'center' }}>
      <Box sx={{ flex: '1 1 320px', minWidth: 0 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 1, mb: 1 }}>
          <Typography variant="subtitle2" component="h2">
            Review progress
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {summary ? `${reviewed.toLocaleString('en-US')} of ${plural(total, 'element', 'elements')} reviewed` : error ? 'Review counts are not available' : <Skeleton width={160} />}
          </Typography>
        </Box>
        <LinearProgress variant="determinate" value={value} aria-label="Elements reviewed" sx={{ height: 8, borderRadius: 4 }} />
      </Box>
      {summary && summary.needs_review > 0 && (
        <Chip size="small" color="warning" icon={<WaitingIcon aria-hidden />} label={`${summary.needs_review.toLocaleString('en-US')} need review`} />
      )}
      {summary && summary.checks.failed > 0 && (
        <Chip size="small" color="error" icon={<FailedIcon aria-hidden />} label={`${summary.checks.failed.toLocaleString('en-US')} rejected by checks`} />
      )}
      {failedTables > 0 && <Chip size="small" color="warning" icon={<TableIcon aria-hidden />} label={`${failedCountWords(lastRun?.failedTables ?? [])} failed`} />}
    </Paper>
  );
}
