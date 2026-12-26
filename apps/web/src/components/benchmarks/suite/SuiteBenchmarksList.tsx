// "Benchmarks on this suite" (issue #251, docs/specs/BENCHMARKS.md §5): each
// benchmark run on the suite with the semantics it ran on (factory,
// modified or generated), its status, top accuracy and start time.
import type { ReactNode } from 'react';
import { Box, Link, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink, useNavigate } from 'react-router-dom';

import type { BenchmarkListItem } from '../../../types/benchmarks';
import { ResponsiveList, StatusChip, type Column, RelativeTime, toValidDate } from '../../../ui';
import { benchmarkStatusChip } from '../BenchmarksTable';
import { benchmarkPath } from '../paths';
import { formatInterval, formatShare } from '../format';

/** The semantics a benchmark ran on, as a chip: Factory, Modified, Generated (BM.19), or Not recorded. */
export function SemanticsChip({ state }: { state: BenchmarkListItem['semanticsState'] }) {
  if (state === 'factory') return <StatusChip status="ready" label="Factory" />;
  if (state === 'modified') return <StatusChip status="partial" label="Modified" />;
  if (state === 'generated') return <StatusChip status="generated" label="Generated" />;
  return <StatusChip status="draft" label="Not recorded" />;
}

function accuracy(b: BenchmarkListItem): string {
  if (b.headlineWithheld) return 'Headline withheld';
  const share = formatShare(b.topArm?.accuracy);
  if (!share) return b.status === 'queued' || b.status === 'running' ? 'Nothing judged yet' : 'No judged trials';
  if (b.status === 'queued' || b.status === 'running') return `${share} so far`;
  const interval = formatInterval(b.topArm?.interval);
  return interval ? `${share} (${interval})` : share;
}

function started(b: BenchmarkListItem): ReactNode {
  if (toValidDate(b.startedAt)) return <RelativeTime value={b.startedAt} interactive={false} />;
  return b.status === 'queued' ? 'Not started' : '—';
}

export interface SuiteBenchmarksListProps {
  items: readonly BenchmarkListItem[];
}

export function SuiteBenchmarksList({ items }: SuiteBenchmarksListProps) {
  const navigate = useNavigate();
  const columns: Column<BenchmarkListItem>[] = [
    {
      key: 'name',
      header: 'Name',
      render: (b) => (
        <Link component={RouterLink} to={benchmarkPath(b.id)} variant="body2" underline="hover" sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>
          {b.name}
        </Link>
      ),
    },
    { key: 'semantics', header: 'Semantics', render: (b) => <SemanticsChip state={b.semanticsState} />, width: 140 },
    {
      key: 'status',
      header: 'Status',
      render: (b) => {
        const chip = benchmarkStatusChip(b);
        return <StatusChip status={chip.status} label={chip.label} />;
      },
      width: 190,
    },
    { key: 'accuracy', header: 'Accuracy', render: (b) => <Typography variant="body2">{accuracy(b)}</Typography> },
    { key: 'started', header: 'Started', render: (b) => <Typography variant="body2">{started(b)}</Typography>, width: 150 },
  ];

  const renderCard = (b: BenchmarkListItem) => {
    const chip = benchmarkStatusChip(b);
    return (
      <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
        <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere', mb: 1 }}>
          <Link component={RouterLink} to={benchmarkPath(b.id)} underline="hover" sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 44 }}>
            {b.name}
          </Link>
        </Typography>
        <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', mb: 1 }}>
          <SemanticsChip state={b.semanticsState} />
          <StatusChip status={chip.status} label={chip.label} />
        </Stack>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', columnGap: 2, rowGap: 0.5 }}>
          <Typography variant="body2" color="text.secondary">
            Accuracy
          </Typography>
          <Typography variant="body2">{accuracy(b)}</Typography>
          <Typography variant="body2" color="text.secondary">
            Started
          </Typography>
          <Typography variant="body2">{started(b)}</Typography>
        </Box>
      </Paper>
    );
  };

  return <ResponsiveList items={items} columns={columns} renderCard={renderCard} getKey={(b) => b.id} onRowClick={(b) => navigate(benchmarkPath(b.id))} aria-label="Benchmarks on this suite" />;
}
