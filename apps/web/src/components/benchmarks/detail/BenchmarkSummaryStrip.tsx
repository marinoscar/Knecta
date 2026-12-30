// The summary strip of a benchmark (issue #253, docs/specs/BENCHMARKS.md §9,
// §11.3): trials with verdict counts, run health (or "Headline withheld"),
// spend against budget, ontology lift (or "Not measured"). API values only.
import { Box, LinearProgress, Paper, Typography } from '@mui/material';
import type { ReactNode } from 'react';

import type { BenchmarkScorecard } from '../../../types/benchmark-scorecard';
import type { BenchmarkDetail } from '../../../types/benchmarks';
import { NO_PRICE_BUDGET_NOTE, formatLift, formatShare, formatSpend } from '../format';
import type { ArmInfo } from './arms';

function Tile({ label, value, tone, children }: { label: string; value: ReactNode; tone?: 'success.main' | 'warning.main'; children?: ReactNode }) {
  return (
    <Box sx={{ minWidth: 0 }} role="group" aria-label={label}>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
        {label}
      </Typography>
      <Typography variant="h6" component="p" sx={{ m: 0, color: tone, overflowWrap: 'anywhere' }}>
        {value}
      </Typography>
      {children}
    </Box>
  );
}

function Caption({ children }: { children: ReactNode }) {
  return (
    <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
      {children}
    </Typography>
  );
}

/** "548 passed · 193 failed · 6 error", zero counts left out (except passed). */
export function verdictLine(v: { pass: number; fail: number; error: number; skipped: number }): string {
  const parts = [`${v.pass} passed`];
  if (v.fail) parts.push(`${v.fail} failed`);
  if (v.error) parts.push(`${v.error} error`);
  if (v.skipped) parts.push(`${v.skipped} skipped`);
  return parts.join(' · ');
}

export interface BenchmarkSummaryStripProps {
  benchmark: BenchmarkDetail;
  scorecard: BenchmarkScorecard | undefined;
  arms: ArmInfo[];
}

export function BenchmarkSummaryStrip({ benchmark, scorecard, arms }: BenchmarkSummaryStripProps) {
  const { progress } = benchmark;
  const health = scorecard?.health;
  const withheld = health?.headlineWithheld ?? benchmark.headlineWithheld;
  const live = benchmark.status === 'queued' || benchmark.status === 'running';
  const done = progress.total > 0 ? Math.min(100, (progress.done / progress.total) * 100) : 0;
  const budget = benchmark.budgetUsd;
  const spentShare = budget && budget > 0 && benchmark.spentUsd !== null ? Math.min(100, (benchmark.spentUsd / budget) * 100) : null;
  const labelOf = (ref: string) => arms.find((a) => a.ref === ref)?.label ?? ref;
  const pairs = (scorecard?.ontologyLift ?? []).filter((l) => l.accuracyDeltaPoints !== null);

  let healthTile: ReactNode;
  if (withheld) {
    healthTile = (
      <Tile label="Run health" value="Headline withheld" tone="warning.main">
        <Caption>{health?.reason ?? benchmark.headlineWithheldReason ?? 'Too many trials ended in an error to report accuracy.'}</Caption>
      </Tile>
    );
  } else if (!health || health.executedTrials === 0) {
    healthTile = (
      <Tile label="Run health" value="Not measured yet">
        <Caption>No trial has run yet.</Caption>
      </Tile>
    );
  } else {
    healthTile = (
      <Tile label="Run health" value="Healthy" tone="success.main">
        <Caption>
          {formatShare(health.errorRate ?? 0)} of the trials that ran ended in an error (limit {formatShare(health.maxErrorRate, 0)})
        </Caption>
      </Tile>
    );
  }

  let liftTile: ReactNode;
  if (scorecard?.ontologyLift === null || (scorecard && scorecard.ontologyLift.length === 0)) {
    liftTile = (
      <Tile label="Ontology lift" value="Not measured">
        <Caption>Add a schema-only arm with the same model to measure it.</Caption>
      </Tile>
    );
  } else if (withheld) {
    liftTile = (
      <Tile label="Ontology lift" value="Headline withheld">
        <Caption>Not shown while the run is unhealthy.</Caption>
      </Tile>
    );
  } else if (pairs.length === 0) {
    liftTile = (
      <Tile label="Ontology lift" value={scorecard ? 'Not measured yet' : '—'}>
        <Caption>{scorecard ? 'Both arms of the pair need judged trials.' : 'Loading the scorecard.'}</Caption>
      </Tile>
    );
  } else {
    const first = pairs[0];
    liftTile = (
      <Tile label="Ontology lift" value={formatLift(first.accuracyDeltaPoints!).replace('pts', 'points')}>
        {pairs.map((p) => (
          <Caption key={`${p.controlArmRef}-${p.ontologyArmRef}`}>
            {pairs.length > 1 ? `${labelOf(p.ontologyArmRef)} against ${labelOf(p.controlArmRef)}: ${formatLift(p.accuracyDeltaPoints!)}, ` : 'Same model, with and without the ontology: '}
            {p.fixedQuestionIds.length} {p.fixedQuestionIds.length === 1 ? 'question' : 'questions'} fixed, {p.brokenQuestionIds.length} broken
            {live ? ' so far' : ''}
          </Caption>
        ))}
      </Tile>
    );
  }

  return (
    <Paper
      variant="outlined"
      component="section"
      aria-label="Summary"
      sx={{ p: { xs: 2, sm: 3 }, display: 'grid', gap: { xs: 2, sm: 3 }, gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}
    >
      <Tile label="Trials" value={`${progress.done} of ${progress.total}`}>
        <Caption>{verdictLine(progress.byVerdict)}</Caption>
        {live && <LinearProgress variant="determinate" value={done} aria-label={`${progress.done} of ${progress.total} trials done`} sx={{ mt: 1, borderRadius: 1 }} />}
      </Tile>
      {healthTile}
      <Tile label="Spend" value={formatSpend(benchmark)}>
        {spentShare !== null ? (
          <LinearProgress
            variant="determinate"
            value={spentShare}
            color={spentShare >= 100 ? 'warning' : 'primary'}
            aria-label={`Spend: ${formatSpend(benchmark)}`}
            sx={{ mt: 1, borderRadius: 1 }}
          />
        ) : (
          (budget === null || budget === undefined) && <Caption>No budget set.</Caption>
        )}
        {!benchmark.costKnown && (
          <Caption>
            {benchmark.spentUsd === null ? 'No price was known for the models.' : 'A model price was unknown: the spend is a lower bound.'}
            {budget !== null && budget !== undefined ? ` ${NO_PRICE_BUDGET_NOTE}` : ''}
          </Caption>
        )}
      </Tile>
      {liftTile}
    </Paper>
  );
}
