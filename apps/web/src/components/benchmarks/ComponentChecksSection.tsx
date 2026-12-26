// Component checks on the Benchmarks page (docs/specs/BENCHMARKS.md §7, §11.1):
// four tiles (context-pack recall, join paths, value index matches, semantic
// model against gold), the last run line and "Run checks". Each tile shows its
// outcome as a word plus colour; an inconclusive check shows its reason. While
// the checks run, or when they failed, their steps take the place of the tiles (#829).
import type { ReactNode } from 'react';
import PlayArrowOutlinedIcon from '@mui/icons-material/PlayArrowOutlined';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';

import type { BenchmarkCheck, BenchmarkCheckOutcome, BenchmarkCheckRun, BenchmarkCheckRunResults } from '../../types/benchmarks';
import { BENCHMARK_CHECK_NAMES, isCheckRunLive } from '../../types/benchmarks';
import { ErrorBanner, ListSkeleton, StatusChip, DateTime, toValidDate } from '../../ui';
import { BenchmarkJobCard } from './jobs/BenchmarkJobCard';
import { formatDuration, formatShare } from './format';

interface Tile {
  key: string;
  label: string;
  /** The headline figure; null when there is none. */
  value: string | null;
  caption: string;
  /** Null: the check is not part of the run. */
  outcome: BenchmarkCheckOutcome | null;
  reason?: string;
}

/** An outcome as a StatusChip: a known kit status for the tone, and a word. */
const OUTCOME_CHIP: Record<BenchmarkCheckOutcome, { status: string; label: string }> = {
  passed: { status: 'succeeded', label: 'Passed' },
  failed: { status: 'failed', label: 'Failed' },
  inconclusive: { status: 'partial', label: 'Inconclusive' },
  skipped: { status: 'cancelled', label: 'Skipped' },
};

function metric(check: BenchmarkCheck | undefined, key: string): number | null {
  const value = check?.metrics?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** The four tiles of a run's results. A check missing from the run reads "Not run". */
export function checkTiles(results: BenchmarkCheckRunResults | null): Tile[] {
  const checks = results?.checks ?? [];
  const byName = (name: string) => checks.find((c) => c.name === name);
  const cp = byName(BENCHMARK_CHECK_NAMES.contextPackRecall);
  const jp = byName(BENCHMARK_CHECK_NAMES.joinPaths);
  const vi = byName(BENCHMARK_CHECK_NAMES.valueIndexMatches);
  // A later phase adds the semantic model check; match it by its prefix.
  const sm = checks.find((c) => c.name.startsWith('semantic_model'));

  const joinNotes: string[] = [];
  const wrongDirection = metric(jp, 'wrongDirection');
  const notDerivable = metric(jp, 'notDerivable');
  if (wrongDirection) joinNotes.push(`${wrongDirection} in the wrong direction`);
  if (notDerivable) joinNotes.push(`${notDerivable} not derivable`);
  const precision = formatShare(metric(vi, 'precision'));
  const meanDatasets = metric(cp, 'meanPackDatasets');
  // The API sends `relationshipsF1` (checks/component-checks.service.ts).
  const f1 = metric(sm, 'relationshipsF1');

  return [
    {
      key: 'contextPack',
      label: 'Context-pack recall',
      value: formatShare(metric(cp, 'strictRecall')),
      caption: cp
        ? `${cp.passed} of ${cp.total} questions had every needed dataset in the pack${meanDatasets !== null ? ` · mean pack ${meanDatasets.toFixed(1)} datasets` : ''}`
        : 'Not run',
      outcome: cp?.outcome ?? null,
      reason: cp?.reason,
    },
    {
      key: 'joinPaths',
      label: 'Join paths',
      value: formatShare(metric(jp, 'exactMatchRate')),
      caption: jp ? [`${jp.passed} of ${jp.total} resolved trees match the reference joins`, ...joinNotes].join(' · ') : 'Not run',
      outcome: jp?.outcome ?? null,
      reason: jp?.reason,
    },
    {
      key: 'valueIndex',
      label: 'Value index matches',
      value: formatShare(metric(vi, 'recall')),
      caption: vi ? `${vi.passed} of ${vi.total} phrases mapped to the right field and value${precision ? ` · precision ${precision}` : ''}` : 'Not run',
      outcome: vi?.outcome ?? null,
      reason: vi?.reason,
    },
    {
      key: 'semanticModel',
      label: 'Semantic model against gold',
      value: f1 !== null ? f1.toFixed(2) : null,
      caption: sm ? `${sm.passed} of ${sm.total} passed · calls the model` : 'Not part of these checks: it calls the model',
      outcome: sm?.outcome ?? null,
      reason: sm?.reason,
    },
  ];
}

function CheckTile({ tile, live }: { tile: Tile; live: boolean }) {
  const chip = tile.outcome ? OUTCOME_CHIP[tile.outcome] : null;
  const inconclusive = tile.outcome === 'inconclusive';
  return (
    <Paper variant="outlined" component="li" aria-label={tile.label} sx={{ p: 2, minWidth: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      <Typography variant="body2" color="text.secondary">
        {tile.label}
      </Typography>
      {!inconclusive && (
        <Typography variant="h5" component="p" sx={{ fontWeight: 600 }}>
          {tile.value ?? (live ? 'Running' : '—')}
        </Typography>
      )}
      {chip && (
        <Box>
          <StatusChip status={chip.status} label={chip.label} />
        </Box>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {inconclusive ? (tile.reason ?? 'The check could not run.') : tile.caption}
      </Typography>
    </Paper>
  );
}

/** "No chat model calls · last run Dec 21, 2026 on commit 1473ff3 · 48 s". */
function lastRunLine(run: BenchmarkCheckRun | null, suiteTitle: string): ReactNode {
  if (!run) return `No chat model calls · never run on ${suiteTitle}`;
  const at = run.completedAt ?? run.startedAt;
  let ms: number | null = run.results?.durationMs ?? null;
  if (ms === null && run.startedAt && run.completedAt) ms = new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime();
  return (
    <>
      No chat model calls · last run
      {toValidDate(at) && (
        <>
          {' '}
          <DateTime value={at} format="date" />
        </>
      )}
      {run.commit ? ` on commit ${run.commit.slice(0, 7)}` : ''}
      {ms !== null && Number.isFinite(ms) && ms >= 0 ? ` · ${formatDuration(ms)}` : ''}
    </>
  );
}

export interface ComponentChecksSectionProps {
  /** `undefined` while loading; null: never run. */
  run: BenchmarkCheckRun | null | undefined;
  error: string | null;
  suiteTitle: string;
  /** The viewer has `benchmarks:run`. */
  canRun: boolean;
  /** A start request is in flight. */
  starting: boolean;
  onRun: () => void;
  onRetry: () => void;
}

export function ComponentChecksSection({ run, error, suiteTitle, canRun, starting, onRun, onRetry }: ComponentChecksSectionProps) {
  const live = run ? isCheckRunLive(run.status) : false;
  /** Of a run without results: one that goes on or failed. */
  const job = run && run.status !== 'completed' ? run.progress : null;
  const canRetry = canRun && run?.status === 'failed' && (job?.canRetry ?? false);
  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ alignItems: { xs: 'stretch', sm: 'center' }, mb: 2 }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {run === undefined ? 'No chat model calls' : lastRunLine(run, suiteTitle)}
          </Typography>
          {run && run.status !== 'completed' && (
            <Box sx={{ mt: 0.5 }}>
              <StatusChip status={run.status} />
            </Box>
          )}
        </Box>
        {canRun && !canRetry && (
          <Button
            variant="outlined"
            startIcon={<PlayArrowOutlinedIcon />}
            onClick={onRun}
            disabled={starting || live || run === undefined}
            sx={{ minHeight: { xs: 44, sm: 'auto' }, flexShrink: 0 }}
          >
            Run checks
          </Button>
        )}
      </Stack>
      <ErrorBanner error={error} onRetry={onRetry} />
      {!job && run?.status === 'failed' && <ErrorBanner error={`The last check run failed${run.results?.error ? `: ${run.results.error}` : '.'}`} />}
      {job ? (
        <BenchmarkJobCard progress={job} message={run?.results?.error} onRetry={canRetry ? onRun : undefined} retrying={starting} />
      ) : run === undefined && !error ? (
        <ListSkeleton rows={2} />
      ) : (
        <Box
          component="ul"
          aria-label="Component checks"
          sx={{
            m: 0,
            p: 0,
            display: 'grid',
            gap: 2,
            gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' },
          }}
        >
          {checkTiles(run?.results ?? null).map((tile) => (
            <CheckTile key={tile.key} tile={tile} live={live} />
          ))}
        </Box>
      )}
    </Box>
  );
}
