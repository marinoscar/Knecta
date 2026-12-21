// The leaderboard (issue #253, docs/specs/BENCHMARKS.md §9, §11.3): one card
// per arm in ranking order, with accuracy and its 95% interval, all-trials-pass,
// reliability score, cost per correct answer, latency median and p90, model
// calls and context-pack recall; chips Most accurate, Tied, Cheapest per
// correct, Provisional and Control. The ranking is the API's.
import { Box, Chip, Paper, Stack, Typography } from '@mui/material';

import type { BenchmarkArmScorecard, BenchmarkScorecard } from '../../../types/benchmark-scorecard';
import { formatIntervalObject, formatLatency, formatShare, formatSigned, formatUsdSmall } from '../format';
import { swatchSx, type ArmInfo } from './arms';

function badges(arm: BenchmarkArmScorecard): string[] {
  const out: string[] = [];
  const r = arm.ranking;
  if (r.leader) out.push('Most accurate');
  if (r.tied) out.push('Tied');
  if (r.cheapestPerCorrect) out.push('Cheapest per correct');
  if (r.provisional) out.push('Provisional');
  if (arm.control) out.push('Control');
  return out;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography component="dt" variant="caption" color="text.secondary">
        {label}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, fontWeight: 600, overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
    </Box>
  );
}

function ArmCard({ arm, info, k, withheld }: { arm: BenchmarkArmScorecard; info: ArmInfo | undefined; k: number | null; withheld: boolean }) {
  const accuracy = formatShare(arm.accuracy.rate);
  const interval = formatIntervalObject(arm.accuracy.interval);
  const latency = [formatLatency(arm.latency.medianMs), formatLatency(arm.latency.p90Ms)];
  const recall = arm.mode === 'schema_only' ? 'Not applicable' : formatShare(arm.meanRetrievalRecall) ?? 'Not recorded';
  return (
    <Paper variant="outlined" component="article" aria-label={info?.label ?? arm.label} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }}>
      <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', mb: 1 }}>
        <Box component="span" aria-hidden sx={swatchSx(info?.color ?? 'transparent')} />
        <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
          {info?.letter ? `${info.letter} · ` : ''}
          {arm.label}
        </Typography>
        {badges(arm).map((b) => (
          <Chip key={b} size="small" variant="outlined" label={b} />
        ))}
      </Stack>
      {withheld ? (
        <Typography variant="h5" component="p" sx={{ color: 'warning.main', mb: 1.5 }}>
          Headline withheld
        </Typography>
      ) : accuracy ? (
        <Stack direction="row" spacing={1} useFlexGap sx={{ alignItems: 'baseline', flexWrap: 'wrap', mb: 1.5 }}>
          <Typography variant="h3" component="p" sx={{ fontSize: { xs: '2.25rem', sm: '2.75rem' } }}>
            {accuracy}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            accuracy{interval ? ` · ${interval}` : ''}
          </Typography>
        </Stack>
      ) : (
        <Typography variant="h5" component="p" color="text.secondary" sx={{ mb: 1.5 }}>
          Nothing judged yet
        </Typography>
      )}
      <Box component="dl" sx={{ m: 0, display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', columnGap: 2, rowGap: 1.25 }}>
        <Stat label={k ? `All ${k} trials pass` : 'All trials pass'} value={withheld ? 'Withheld' : formatShare(arm.allTrialsPass.share) ?? '—'} />
        <Stat label="Reliability score" value={withheld ? 'Withheld' : formatSigned(arm.reliabilityScore) ?? '—'} />
        <Stat label="Cost per correct answer" value={formatUsdSmall(arm.cost.perCorrectUsd, arm.cost.atLeast) ?? 'No correct answer'} />
        <Stat label="Latency p50 · p90" value={latency[0] && latency[1] ? `${latency[0]} · ${latency[1]}` : '—'} />
        <Stat label="Model calls (median)" value={arm.medianLlmCalls === null ? '—' : String(arm.medianLlmCalls)} />
        <Stat label="Context-pack recall" value={recall} />
      </Box>
    </Paper>
  );
}

export interface BenchmarkLeaderboardProps {
  scorecard: BenchmarkScorecard;
  arms: ArmInfo[];
}

export function BenchmarkLeaderboard({ scorecard, arms }: BenchmarkLeaderboardProps) {
  const withheld = scorecard.health.headlineWithheld;
  return (
    <Box component="section" aria-labelledby="leaderboard-title">
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { sm: 'baseline' }, mb: 1.5 }}>
        <Typography id="leaderboard-title" variant="h6" component="h2">
          Leaderboard
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Ranked by accuracy, then cost per correct answer. Intervals are 95%.
        </Typography>
      </Stack>
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))', lg: `repeat(${Math.min(3, Math.max(1, scorecard.arms.length))}, minmax(0, 1fr))` } }}>
        {scorecard.arms.map((arm) => (
          <ArmCard key={arm.ref} arm={arm} info={arms.find((a) => a.ref === arm.ref)} k={scorecard.trialsPerQuestion} withheld={withheld} />
        ))}
      </Box>
    </Box>
  );
}
