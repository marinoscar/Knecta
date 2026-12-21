// "Questions that did not always pass" (issue #253, docs/specs/BENCHMARKS.md
// §11.3): per question, passes out of trials on each arm, the most common
// reason and a link to a trial. Filters by arm, category and outcome. A
// `ResponsiveList`, windowed past 300 rows.
import { Box, Link, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { useMemo, useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { BenchmarkMatrixState, BenchmarkNotAlwaysPassed, BenchmarkScorecard } from '../../../types/benchmark-scorecard';
import { EmptyState, ResponsiveList, type Column } from '../../../ui';
import { reasonText } from '../format';
import { benchmarkTrialPath } from '../paths';
import type { ArmInfo } from './arms';

/** Windowed past this many rows. */
export const NOT_ALWAYS_PASSED_WINDOW = 300;

type Outcome = 'all' | 'none' | 'mixed' | 'not_judged';
const OUTCOMES: Array<{ value: Outcome; label: string }> = [
  { value: 'all', label: 'Any outcome' },
  { value: 'none', label: 'None passed' },
  { value: 'mixed', label: 'Some passed' },
  { value: 'not_judged', label: 'Not judged' },
];

export interface NotAlwaysPassedListProps {
  benchmarkId: string;
  scorecard: BenchmarkScorecard;
  arms: ArmInfo[];
  questionText: Record<string, string>;
}

/** Keeps a row when the chosen arm (or any arm) has a cell in the chosen state (or any not-all-pass state). */
export function filterNotAlwaysPassed(rows: readonly BenchmarkNotAlwaysPassed[], arm: string, category: string, outcome: Outcome): BenchmarkNotAlwaysPassed[] {
  return rows.filter((row) => {
    if (category && row.category !== category) return false;
    const cells = arm ? row.cells.filter((c) => c.armRef === arm) : row.cells;
    const wanted = (s: BenchmarkMatrixState) => (outcome === 'all' ? s !== 'all' : s === outcome);
    return cells.some((c) => wanted(c.state));
  });
}

export function NotAlwaysPassedList({ benchmarkId, scorecard, arms, questionText }: NotAlwaysPassedListProps) {
  const [arm, setArm] = useState('');
  const [category, setCategory] = useState('');
  const [outcome, setOutcome] = useState<Outcome>('all');
  const rows = useMemo(() => filterNotAlwaysPassed(scorecard.notAlwaysPassed, arm, category, outcome), [scorecard.notAlwaysPassed, arm, category, outcome]);

  const passes = (row: BenchmarkNotAlwaysPassed, ref: string) => {
    const c = row.cells.find((x) => x.armRef === ref);
    return c ? `${c.passes}/${c.trials}` : '—';
  };
  const question = (row: BenchmarkNotAlwaysPassed) => questionText[row.questionId] ?? row.questionId;
  const trialLink = (row: BenchmarkNotAlwaysPassed) =>
    row.sampleTrialId ? (
      <Link component={RouterLink} to={benchmarkTrialPath(benchmarkId, row.sampleTrialId)} aria-label={`Open trial: ${question(row)}`}>
        Open trial
      </Link>
    ) : (
      <Typography variant="body2" color="text.secondary">
        No trial
      </Typography>
    );

  const columns: Column<BenchmarkNotAlwaysPassed>[] = [
    {
      key: 'question',
      header: 'Question',
      render: (r) => (
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2">{question(r)}</Typography>
          {questionText[r.questionId] && (
            <Typography variant="caption" color="text.secondary">
              {r.questionId}
            </Typography>
          )}
        </Box>
      ),
    },
    { key: 'category', header: 'Category', render: (r) => <Typography variant="body2">{r.category}</Typography> },
    ...arms.map<Column<BenchmarkNotAlwaysPassed>>((a) => ({
      key: `arm-${a.ref}`,
      header: <abbr title={`${a.label}: passes out of trials`}>{a.letter}</abbr>,
      align: 'right',
      render: (r) => <Typography variant="body2">{passes(r, a.ref)}</Typography>,
    })),
    {
      key: 'reason',
      header: 'Most common reason',
      render: (r) => (
        <Typography variant="body2" sx={{ whiteSpace: 'normal', maxWidth: 320, overflowWrap: 'anywhere' }}>
          {reasonText(r.mostCommonReason) ?? '—'}
        </Typography>
      ),
    },
    { key: 'trial', header: <Box component="span" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Trial</Box>, render: trialLink },
  ];

  const renderCard = (r: BenchmarkNotAlwaysPassed) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
        {question(r)}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {r.category}
      </Typography>
      <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', my: 1 }}>
        {arms.map((a) => (
          <Typography key={a.ref} variant="body2">
            <abbr title={a.label}>{a.letter}</abbr> {passes(r, a.ref)}
          </Typography>
        ))}
      </Stack>
      {r.mostCommonReason && (
        <Typography variant="body2" sx={{ mb: 1, overflowWrap: 'anywhere' }}>
          {reasonText(r.mostCommonReason)}
        </Typography>
      )}
      <Box sx={{ minHeight: 44, display: 'flex', alignItems: 'center' }}>{trialLink(r)}</Box>
    </Paper>
  );

  const total = scorecard.notAlwaysPassed.length;
  return (
    <Paper variant="outlined" component="section" aria-labelledby="not-always-passed-title" sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { sm: 'baseline' }, mb: 2 }}>
        <Typography id="not-always-passed-title" variant="h6" component="h2">
          Questions that did not always pass
        </Typography>
        <Typography variant="body2" color="text.secondary" aria-live="polite">
          Showing {rows.length} of {total}
        </Typography>
      </Stack>
      {total === 0 ? (
        <EmptyState title="Every question passed on every trial" body="Nothing to list: no question failed, errored or is waiting for a verdict." />
      ) : (
        <>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mb: 2 }}>
            <TextField select size="small" label="Arm" value={arm} onChange={(e) => setArm(e.target.value)} sx={{ minWidth: 180 }}>
              <MenuItem value="">All arms</MenuItem>
              {arms.map((a) => (
                <MenuItem key={a.ref} value={a.ref}>
                  {a.letter} · {a.label}
                </MenuItem>
              ))}
            </TextField>
            <TextField select size="small" label="Category" value={category} onChange={(e) => setCategory(e.target.value)} sx={{ minWidth: 180 }}>
              <MenuItem value="">All categories</MenuItem>
              {scorecard.categories.map((c) => (
                <MenuItem key={c} value={c}>
                  {c}
                </MenuItem>
              ))}
            </TextField>
            <TextField select size="small" label="Outcome" value={outcome} onChange={(e) => setOutcome(e.target.value as Outcome)} sx={{ minWidth: 180 }}>
              {OUTCOMES.map((o) => (
                <MenuItem key={o.value} value={o.value}>
                  {o.label}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
          {rows.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No question matches these filters.
            </Typography>
          ) : (
            <ResponsiveList
              items={rows}
              columns={columns}
              renderCard={renderCard}
              getKey={(r) => r.questionId}
              aria-label="Questions that did not always pass"
              windowAfter={NOT_ALWAYS_PASSED_WINDOW}
            />
          )}
        </>
      )}
    </Paper>
  );
}
