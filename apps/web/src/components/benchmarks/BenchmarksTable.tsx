// The answer benchmarks on the Benchmarks page (docs/specs/BENCHMARKS.md §8, §9, §11.1):
// name, status with progress, suite, arms, top accuracy with its interval (or
// "Headline withheld"), ontology lift (or "Not measured"), spend against budget,
// start time. A table from `md` up, cards below.
import type { ReactNode } from 'react';
import { Box, LinearProgress, Link, Paper, Stack, Tooltip, Typography } from '@mui/material';
import { Link as RouterLink, useNavigate } from 'react-router-dom';

import type { BenchmarkListItem } from '../../types/benchmarks';
import { ResponsiveList, StatusChip, type Column, RelativeTime, toValidDate } from '../../ui';
import { armText, armTextOf, formatInterval, formatLift, formatShare, formatSpend, suiteName, type SuiteTitle } from './format';
import { benchmarkPath } from './paths';

/** The status in words and colour: "Running · 212 of 498", "Headline withheld", "Completed". */
export function benchmarkStatusChip(b: BenchmarkListItem): { status: string; label: string } {
  if (b.status === 'running') return { status: 'running', label: `Running · ${b.progress.done} of ${b.progress.total}` };
  if (b.status === 'completed' && b.headlineWithheld) return { status: 'partial', label: 'Headline withheld' };
  return { status: b.status, label: b.status.charAt(0).toUpperCase() + b.status.slice(1) };
}

function StatusCell({ b }: { b: BenchmarkListItem }) {
  const chip = benchmarkStatusChip(b);
  const share = b.progress.total > 0 ? Math.min(100, (b.progress.done / b.progress.total) * 100) : 0;
  return (
    <Stack spacing={0.75} sx={{ minWidth: 0, alignItems: 'flex-start' }}>
      <StatusChip status={chip.status} label={chip.label} />
      {b.status === 'running' && (
        <LinearProgress
          variant="determinate"
          value={share}
          aria-label={`${b.name}: ${b.progress.done} of ${b.progress.total} trials done`}
          sx={{ width: '100%', minWidth: 96, borderRadius: 1 }}
        />
      )}
    </Stack>
  );
}

function AccuracyCell({ b }: { b: BenchmarkListItem }) {
  if (b.headlineWithheld) {
    return (
      <Box sx={{ minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>
          Headline withheld
        </Typography>
        {b.headlineWithheldReason && (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere', whiteSpace: 'normal', maxWidth: 240 }}>
            {b.headlineWithheldReason}
          </Typography>
        )}
      </Box>
    );
  }
  const top = b.topArm;
  const accuracy = formatShare(top?.accuracy);
  if (!top || !accuracy) {
    return (
      <Typography variant="body2" color="text.secondary">
        {b.status === 'queued' || b.status === 'running' ? 'Nothing judged yet' : 'No judged trials'}
      </Typography>
    );
  }
  const live = b.status === 'running' || b.status === 'queued';
  const interval = formatInterval(top.interval);
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {live ? `${accuracy} so far` : interval ? `${accuracy} (${interval})` : accuracy}
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'break-word', maxWidth: 200 }}>
        {armTextOf(b.arms, top.ref, top.label)}
        {top.provisional ? ' · provisional' : ''}
      </Typography>
    </Box>
  );
}

function LiftCell({ b }: { b: BenchmarkListItem }) {
  if (!b.ontologyLift || b.headlineWithheld) {
    return (
      <Typography variant="body2" color="text.secondary">
        Not measured
      </Typography>
    );
  }
  return <Typography variant="body2">{formatLift(b.ontologyLift.points)}</Typography>;
}

function ArmsCell({ b }: { b: BenchmarkListItem }) {
  const labels = b.arms.map(armText).join(', ');
  return (
    <Tooltip title={labels || 'No arms'}>
      <Typography variant="body2" component="span" aria-label={`${b.arms.length} arms: ${labels}`}>
        {b.arms.length}
      </Typography>
    </Tooltip>
  );
}

function SuiteText({ b, suites }: { b: BenchmarkListItem; suites: readonly SuiteTitle[] | undefined }) {
  return (
    <Box sx={{ minWidth: { xs: 0, md: 130 }, maxWidth: { md: 180 }, whiteSpace: 'normal' }}>
      <Typography variant="body2" sx={{ overflowWrap: 'break-word' }}>
        {suiteName(suites, b.suiteKey, b.suiteVersion)}
      </Typography>
      {b.semanticsState === 'modified' && (
        <Typography variant="caption" color="text.secondary">
          Modified semantics
        </Typography>
      )}
    </Box>
  );
}

function started(b: BenchmarkListItem): ReactNode {
  if (toValidDate(b.startedAt)) return <RelativeTime value={b.startedAt} interactive={false} />;
  return b.status === 'queued' ? 'Not started' : '—';
}

export interface BenchmarksTableProps {
  items: readonly BenchmarkListItem[];
  /** Built-in suites, public packs and ontology suites (an ontology suite's title is its ontology's name). */
  suites: readonly SuiteTitle[] | undefined;
}

export function BenchmarksTable({ items, suites }: BenchmarksTableProps) {
  const navigate = useNavigate();
  const columns: Column<BenchmarkListItem>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (b) => (
        // A minimum width, and words broken only when one is longer than the
        // column: the name never wraps letter by letter.
        <Link
          component={RouterLink}
          to={benchmarkPath(b.id)}
          variant="body2"
          underline="hover"
          sx={{ display: 'inline-block', minWidth: 140, fontWeight: 500, overflowWrap: 'break-word', wordBreak: 'normal' }}
        >
          {b.name}
        </Link>
      ),
    },
    { key: 'status', header: 'Status', render: (b) => <StatusCell b={b} /> },
    { key: 'suite', header: 'Suite', render: (b) => <SuiteText b={b} suites={suites} /> },
    { key: 'arms', header: 'Arms', render: (b) => <ArmsCell b={b} />, align: 'right', width: 64 },
    { key: 'accuracy', header: 'Top accuracy', render: (b) => <AccuracyCell b={b} /> },
    // The lift is on each benchmark's page and in its cards; the table shows it from `xl`, so Started fits from `lg`.
    { key: 'lift', header: 'Ontology lift', render: (b) => <LiftCell b={b} />, hideBelow: 'xl' },
    { key: 'spend', header: 'Spend', render: (b) => <Typography variant="body2">{formatSpend(b)}</Typography>, align: 'right' },
    { key: 'started', header: 'Started', render: (b) => <Typography variant="body2">{started(b)}</Typography>, hideBelow: 'lg' },
  ];

  const renderCard = (b: BenchmarkListItem) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600, overflowWrap: 'anywhere', mb: 1 }}>
        <Link component={RouterLink} to={benchmarkPath(b.id)} underline="hover" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
          {b.name}
        </Link>
      </Typography>
      <StatusCell b={b} />
      <Box component="dl" sx={{ m: 0, mt: 1.5, display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 2, rowGap: 1 }}>
        {(
          [
            ['Top accuracy', <AccuracyCell key="a" b={b} />],
            ['Ontology lift', <LiftCell key="l" b={b} />],
            ['Suite', <SuiteText key="s" b={b} suites={suites} />],
            ['Arms', <Typography key="r" variant="body2">{b.arms.map(armText).join(', ') || '0'}</Typography>],
            ['Spend', <Typography key="p" variant="body2">{formatSpend(b)}</Typography>],
            ['Started', <Typography key="t" variant="body2">{started(b)}</Typography>],
          ] as const
        ).map(([label, value]) => (
          <Box key={label} sx={{ display: 'contents' }}>
            <Typography component="dt" variant="body2" color="text.secondary">
              {label}
            </Typography>
            <Box component="dd" sx={{ m: 0, minWidth: 0 }}>
              {value}
            </Box>
          </Box>
        ))}
      </Box>
    </Paper>
  );

  return <ResponsiveList items={items} columns={columns} renderCard={renderCard} getKey={(b) => b.id} onRowClick={(b) => navigate(benchmarkPath(b.id))} aria-label="Answer benchmarks" />;
}
