// Component checks on the Benchmarks page (docs/specs/BENCHMARKS.md §7, §11.1):
// four tiles (context-pack recall, join paths, value index matches, semantic
// model against gold), the last run line and "Run checks".
import PlayArrowOutlinedIcon from '@mui/icons-material/PlayArrowOutlined';
import { Box, Button, Paper, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';

import type { BenchmarkCheckRun, BenchmarkCheckResults, BenchmarkCheckStatus } from '../../types/benchmarks';
import { isCheckRunLive } from '../../types/benchmarks';
import { ErrorBanner, ListSkeleton, StatusChip } from '../../ui';
import { formatDay, formatDuration, formatShare } from './format';

interface Tile {
  key: string;
  label: string;
  /** The headline figure; null when there is none. */
  value: string | null;
  caption: ReactNode;
  status?: BenchmarkCheckStatus;
  reason?: string | null;
}

/** The four tiles of a run's results; a missing check reads "Not run". */
export function checkTiles(results: BenchmarkCheckResults | null): Tile[] {
  const cp = results?.contextPack ?? null;
  const jp = results?.joinPaths ?? null;
  const vi = results?.valueIndex ?? null;
  const sm = results?.semanticModel ?? null;
  const covered = cp ? (cp.fullyCovered ?? (cp.strictRecall !== null ? Math.round(cp.strictRecall * cp.questions) : null)) : null;
  return [
    {
      key: 'contextPack',
      label: 'Context-pack recall',
      value: cp ? formatShare(cp.strictRecall) : null,
      caption: cp
        ? covered !== null
          ? `${covered} of ${cp.questions} questions had every needed dataset in the pack`
          : `${cp.questions} questions checked`
        : 'Not run',
      status: cp?.status,
      reason: cp?.reason,
    },
    {
      key: 'joinPaths',
      label: 'Join paths',
      value: jp ? formatShare(jp.exactMatch) : null,
      caption: jp ? `${jp.matched} of ${jp.total} resolved trees match the reference joins` : 'Not run',
      status: jp?.status,
      reason: jp?.reason,
    },
    {
      key: 'valueIndex',
      label: 'Value index matches',
      value: vi ? formatShare(vi.recall) : null,
      caption: vi
        ? `${vi.matched} of ${vi.phrases} phrases mapped to the right field and value${vi.precision !== null ? ` · precision ${formatShare(vi.precision)}` : ''}`
        : 'Not run',
      status: vi?.status,
      reason: vi?.reason,
    },
    {
      key: 'semanticModel',
      label: 'Semantic model against gold',
      value: sm && sm.relationshipF1 !== null ? sm.relationshipF1.toFixed(2) : null,
      caption: sm
        ? `Relationship F1: ${sm.found} of ${sm.expected} found, ${sm.extra} extra · calls the model`
        : 'Not part of these checks: it calls the model',
      status: sm?.status,
      reason: sm?.reason,
    },
  ];
}

function CheckTile({ tile, live }: { tile: Tile; live: boolean }) {
  const inconclusive = tile.status === 'inconclusive';
  return (
    <Paper variant="outlined" component="li" aria-label={tile.label} sx={{ p: 2, minWidth: 0, listStyle: 'none' }}>
      <Typography variant="body2" color="text.secondary">
        {tile.label}
      </Typography>
      {inconclusive ? (
        <Box sx={{ my: 1 }}>
          <StatusChip status="partial" label="Inconclusive" />
        </Box>
      ) : (
        <Typography variant="h5" component="p" sx={{ my: 0.5, fontWeight: 600 }}>
          {tile.value ?? (live ? 'Running' : '—')}
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
        {inconclusive ? (tile.reason ?? 'The check could not run.') : tile.caption}
      </Typography>
    </Paper>
  );
}

/** "No chat model calls · last run 21 Dec 2026 on commit 1473ff3 · 48 s". */
function lastRunLine(run: BenchmarkCheckRun | null, suiteTitle: string): string {
  const parts = ['No chat model calls'];
  if (!run) {
    parts.push(`never run on ${suiteTitle}`);
    return parts.join(' · ');
  }
  const day = formatDay(run.completedAt ?? run.startedAt ?? run.createdAt);
  let last = day ? `last run ${day}` : 'last run';
  if (run.gitSha) last += ` on commit ${run.gitSha.slice(0, 7)}`;
  parts.push(last);
  if (run.startedAt && run.completedAt) {
    const ms = new Date(run.completedAt).getTime() - new Date(run.startedAt).getTime();
    if (Number.isFinite(ms) && ms >= 0) parts.push(formatDuration(ms));
  }
  return parts.join(' · ');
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
        {canRun && (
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
      {run?.status === 'failed' && run.errorMessage && <ErrorBanner error={`The last check run failed: ${run.errorMessage}`} />}
      {run === undefined && !error ? (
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
