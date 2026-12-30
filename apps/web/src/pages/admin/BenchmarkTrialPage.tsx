// `/admin/settings/benchmarks/:id/trials/:trialId` (issue #254,
// docs/specs/BENCHMARKS.md §8, §11.5; mock docs/benchmarks/mocks/05-trial-drill-down.html):
// one trial down to its SQL. The question as the heading, the verdict and its
// reason, arm, attempt, time, calls, tokens and cost; the named checks; the
// reference SQL beside the generated SQL with row counts (never a row);
// grounding; model calls and "Open full trace" (needs `data_agent:read` too,
// because prompts can hold indexed values); the question across arms and
// attempts. A trial whose chat was deleted says "Chat removed" and still renders
// from the trial row. Reading needs `benchmarks:read` (the Benchmarks card).
import { Alert, Stack, Typography } from '@mui/material';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

import { trialChip } from '../../components/benchmarks/detail/BenchmarkTrialsList';
import { UNKNOWN_COST, armLetter, armTextOf, formatLatency, knownCostText, reasonText } from '../../components/benchmarks/format';
import { benchmarkPath } from '../../components/benchmarks/paths';
import { ChecksSection, GroundingSection, ModelCallsSection, SiblingsSection, SqlSection } from '../../components/benchmarks/trial/TrialSections';
import { usePermissions } from '../../hooks/usePermissions';
import { getBenchmark, getBenchmarkTrial } from '../../services/benchmarks';
import type { BenchmarkDetail, BenchmarkTrialDetail } from '../../types/benchmarks';
import { CardSkeleton, ErrorBanner, ListSkeleton, PageContainer, PageHeader, StatusChip, useBreakpoint } from '../../ui';

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** "ambiguous_join · arm A, Ontology · gpt-5.5 · trial 2 of 3 · 7.4 s · 2 model calls · 9,912 tokens · $0.051". */
export function trialFacts(t: BenchmarkTrialDetail, trialsPerQuestion: number | null, letter: string | null, armLabel = t.armLabel): string {
  const m = t.metrics;
  const ofArm = t.siblings.filter((s) => s.armRef === t.armRef).length;
  const k = trialsPerQuestion ?? (ofArm > 0 ? ofArm : null);
  const parts = [t.category, letter ? `arm ${letter}, ${armLabel}` : armLabel, k ? `trial ${t.trialIndex + 1} of ${k}` : `trial ${t.trialIndex + 1}`];
  const duration = formatLatency(m.durationMs ?? t.durationMs);
  if (duration) parts.push(duration);
  const calls = m.llmCalls ?? t.llmCalls;
  if (calls !== null && calls !== undefined) parts.push(`${calls} ${calls === 1 ? 'model call' : 'model calls'}`);
  if (m.promptTokens !== null || m.completionTokens !== null) parts.push(`${((m.promptTokens ?? 0) + (m.completionTokens ?? 0)).toLocaleString('en-US')} tokens`);
  const cost = knownCostText(m.costUsd ?? t.costUsd, m.costKnown ?? t.costKnown);
  if (cost) parts.push(cost === UNKNOWN_COST ? 'cost unknown' : cost);
  return parts.join(' · ');
}

export default function BenchmarkTrialPage() {
  const { id = '', trialId = '' } = useParams<{ id: string; trialId: string }>();
  const { isPhone } = useBreakpoint();
  const { hasPermission } = usePermissions();
  const canReadTraces = hasPermission('data_agent:read');

  const [trial, setTrial] = useState<BenchmarkTrialDetail | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setError(null);
    const [t, b] = await Promise.allSettled([getBenchmarkTrial(id, trialId), getBenchmark(id)]);
    if (!mounted.current) return;
    if (b.status === 'fulfilled') setBenchmark(b.value);
    if (t.status === 'fulfilled') setTrial(t.value);
    else setError(message(t.reason, 'Could not load the trial'));
  }, [id, trialId]);

  useEffect(() => {
    setTrial(null);
    void load();
  }, [load]);

  const back = { to: benchmarkPath(id), label: benchmark?.name ?? 'Benchmark' };
  const chip = trial ? trialChip(trial) : null;
  const reason = reasonText(trial?.failureReason);
  // A finished trial with no chat: it was deleted ("Also delete the chats its trials ran in").
  const chatRemoved = !!trial && trial.status === 'completed' && !trial.traceAvailable;
  const armIndex = trial && benchmark ? benchmark.arms.findIndex((a) => a.ref === trial.armRef) : -1;
  const letter = armIndex >= 0 ? armLetter(armIndex) : null;
  const title = trial ? (trial.question?.text ?? trial.questionId) : error ? 'Trial' : 'Loading trial…';

  return (
    <PageContainer width="wide">
      <PageHeader title={title} variant="h5" back={isPhone ? undefined : back}>
        {trial && chip && (
          <>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
              <StatusChip status={chip.status} label={reason ? `${chip.label} · ${reason}` : chip.label} />
              {chatRemoved && <StatusChip status="draft" label="Chat removed" />}
              {!trial.question && <StatusChip status="draft" label="Question no longer in the suite" />}
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
              {trialFacts(trial, benchmark?.trialsPerQuestion ?? null, letter, armTextOf(benchmark?.arms, trial.armRef, trial.armLabel))}
            </Typography>
            {trial.question && (
              <Typography variant="caption" color="text.secondary">
                {trial.questionId}
                {trial.question.followUpOf ? ` · follow-up of ${trial.question.followUpOf}` : ''}
              </Typography>
            )}
          </>
        )}
      </PageHeader>

      {!trial ? (
        error ? (
          <ErrorBanner error={error} onRetry={() => void load()} />
        ) : (
          <Stack spacing={2}>
            <CardSkeleton />
            <ListSkeleton rows={4} />
          </Stack>
        )
      ) : (
        <Stack spacing={{ xs: 2, sm: 3 }}>
          {chatRemoved && (
            <Alert severity="info">Chat removed: the chat this trial ran in was deleted, so its full trace is gone. Everything below comes from the trial row.</Alert>
          )}
          {trial.status === 'pending' && <Alert severity="info">This trial has not run yet.</Alert>}
          {trial.status === 'running' && <Alert severity="info">This trial is running. Reload the page once it ends.</Alert>}
          {trial.status === 'skipped' && <Alert severity="info">Skipped{reason ? `: ${reason}` : ''}. The trial did not run.</Alert>}
          {trial.verdict === 'error' && (
            <Alert severity="error">
              Error{reason ? `: ${reason}` : ''}. An infrastructure failure, not a wrong answer: the trial is left out of accuracy and counts toward run health.
            </Alert>
          )}
          <ChecksSection trial={trial} />
          <SqlSection trial={trial} />
          <GroundingSection trial={trial} />
          <ModelCallsSection trial={trial} canReadTraces={canReadTraces} />
          <SiblingsSection trial={trial} arms={benchmark?.arms} />
        </Stack>
      )}
    </PageContainer>
  );
}
