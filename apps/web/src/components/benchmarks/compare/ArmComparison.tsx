// One matched arm against the baseline (issue #254, docs/specs/BENCHMARKS.md
// §10): the headline metrics, accuracy by category, and the questions fixed
// and broken, each linking to a trial on both sides. Figures, deltas and noise
// flags are the API's; nothing is computed here.
import { Box, Link, Paper, Stack, Typography } from '@mui/material';
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { BenchmarkArmComparison, BenchmarkCompareMetric, BenchmarkFlippedQuestion, BenchmarkMetricDelta } from '../../../types/benchmarks';
import { EmptyState, ResponsiveList, type Column } from '../../../ui';
import { formatIntervalObject } from '../format';
import { benchmarkTrialPath } from '../paths';
import { visuallyHidden } from '../visuallyHidden';
import { ChangeChip } from './ChangeChip';
import { COMPARE_METRICS, HEADLINE_METRICS, changeKind, formatChange, formatMetricValue, type ChangeKind } from './compareFormat';

export function Section({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-labelledby={id} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { sm: 'baseline' }, mb: 2 }}>
        <Typography id={id} variant="h6" component="h2">
          {title}
        </Typography>
        {aside && (
          <Typography variant="body2" color="text.secondary" component="div">
            {aside}
          </Typography>
        )}
      </Stack>
      {children}
    </Paper>
  );
}

interface Row {
  key: string;
  label: string;
  baseline: string;
  current: string;
  baselineNote: string | null;
  currentNote: string | null;
  change: string;
  kind: ChangeKind;
}

function metricRow(key: string, label: string, metric: BenchmarkCompareMetric, d: BenchmarkMetricDelta, withheld: boolean): Row {
  if (withheld) {
    return { key, label, baseline: 'Withheld', current: 'Withheld', baselineNote: null, currentNote: null, change: '—', kind: 'not_comparable' };
  }
  return {
    key,
    label,
    baseline: formatMetricValue(metric, d.baseline, d.atLeast?.baseline),
    current: formatMetricValue(metric, d.current, d.atLeast?.current),
    baselineNote: d.kind === 'rate' ? formatIntervalObject(d.baselineInterval) : null,
    currentNote: d.kind === 'rate' ? formatIntervalObject(d.currentInterval) : null,
    change: formatChange(metric, d),
    kind: changeKind(d),
  };
}

function Value({ text, note }: { text: string; note: string | null }) {
  return (
    <Box>
      <Typography variant="body2">{text}</Typography>
      {note && (
        <Typography variant="caption" color="text.secondary" aria-label={`95% interval ${note}`}>
          {note}
        </Typography>
      )}
    </Box>
  );
}

function DeltaList({ rows, firstHeader, label }: { rows: Row[]; firstHeader: string; label: string }) {
  const columns: Column<Row>[] = [
    { key: 'label', header: firstHeader, render: (r) => <Typography variant="body2">{r.label}</Typography> },
    { key: 'baseline', header: 'Baseline', align: 'right', render: (r) => <Value text={r.baseline} note={r.baselineNote} /> },
    { key: 'current', header: 'This', align: 'right', render: (r) => <Value text={r.current} note={r.currentNote} /> },
    { key: 'change', header: 'Change', align: 'right', render: (r) => <Typography variant="body2">{r.change}</Typography> },
    { key: 'kind', header: 'Verdict', render: (r) => <ChangeChip kind={r.kind} />, width: 150 },
  ];
  const renderCard = (r: Row) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
          {r.label}
        </Typography>
        <ChangeChip kind={r.kind} />
      </Stack>
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        Baseline {r.baseline} · This {r.current} · Change {r.change}
      </Typography>
    </Paper>
  );
  return <ResponsiveList items={rows} columns={columns} renderCard={renderCard} getKey={(r) => r.key} aria-label={label} />;
}

function FlippedList({
  id,
  title,
  rows,
  currentId,
  baselineId,
  questionText,
  empty,
}: {
  id: string;
  title: string;
  rows: readonly BenchmarkFlippedQuestion[];
  currentId: string;
  baselineId: string;
  questionText: Record<string, string>;
  empty: string;
}) {
  const question = (q: BenchmarkFlippedQuestion) => questionText[q.questionId] ?? q.questionId;
  const links = (q: BenchmarkFlippedQuestion) => (
    <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', minHeight: 44, alignItems: 'center' }}>
      {q.currentTrialId ? (
        // The accessible name starts with the visible words; the question follows for screen readers.
        <Link component={RouterLink} to={benchmarkTrialPath(currentId, q.currentTrialId)}>
          This trial
          <Box component="span" sx={visuallyHidden}>
            {`: ${question(q)}`}
          </Box>
        </Link>
      ) : (
        <Typography variant="body2" color="text.secondary">
          No trial here
        </Typography>
      )}
      {q.baselineTrialId ? (
        <Link component={RouterLink} to={benchmarkTrialPath(baselineId, q.baselineTrialId)}>
          Baseline trial
          <Box component="span" sx={visuallyHidden}>
            {`: ${question(q)}`}
          </Box>
        </Link>
      ) : (
        <Typography variant="body2" color="text.secondary">
          No baseline trial
        </Typography>
      )}
    </Stack>
  );
  const columns: Column<BenchmarkFlippedQuestion>[] = [
    {
      key: 'question',
      header: 'Question',
      render: (q) => (
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {question(q)}
          </Typography>
          {questionText[q.questionId] && (
            <Typography variant="caption" color="text.secondary">
              {q.questionId}
            </Typography>
          )}
        </Box>
      ),
    },
    { key: 'category', header: 'Category', render: (q) => <Typography variant="body2">{q.category}</Typography> },
    { key: 'trials', header: 'Trials', render: links, width: 240 },
  ];
  const renderCard = (q: BenchmarkFlippedQuestion) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Typography variant="subtitle2" component="h4" sx={{ overflowWrap: 'anywhere' }}>
        {question(q)}
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {q.category}
      </Typography>
      {links(q)}
    </Paper>
  );
  return (
    <Box component="section" aria-labelledby={id} sx={{ minWidth: 0 }}>
      <Typography id={id} variant="subtitle1" component="h3" sx={{ fontWeight: 600, mb: 1 }}>
        {title} · {rows.length} {rows.length === 1 ? 'question' : 'questions'}
      </Typography>
      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {empty}
        </Typography>
      ) : (
        <ResponsiveList items={rows} columns={columns} renderCard={renderCard} getKey={(q) => q.questionId} aria-label={`${title} questions`} />
      )}
    </Box>
  );
}

export interface ArmComparisonProps {
  arm: BenchmarkArmComparison;
  currentId: string;
  baselineId: string;
  /** Either side's headline is withheld: accuracy, all-trials-pass and reliability are not compared. */
  headlineWithheld: boolean;
  questionText: Record<string, string>;
}

export function ArmComparison({ arm, currentId, baselineId, headlineWithheld, questionText }: ArmComparisonProps) {
  const ref = arm.current.ref;
  const headline = COMPARE_METRICS.map((m) => metricRow(m.key, m.label, m.key, arm.deltas[m.key], headlineWithheld && HEADLINE_METRICS.has(m.key)));
  const categories: Row[] = arm.categories.map((c) => {
    if (!c.inCurrent || !c.inBaseline) {
      return {
        key: c.category,
        label: c.category,
        baseline: c.inBaseline ? formatMetricValue('accuracy', c.deltas.accuracy.baseline) : 'Not in the baseline',
        current: c.inCurrent ? formatMetricValue('accuracy', c.deltas.accuracy.current) : 'Not in this run',
        baselineNote: null,
        currentNote: null,
        change: '—',
        kind: 'not_comparable',
      };
    }
    return metricRow(c.category, c.category, 'accuracy', c.deltas.accuracy, headlineWithheld);
  });
  const matched = arm.matchedBy === 'label' ? ` (matched by label to ${arm.baseline.label})` : '';

  return (
    <Stack spacing={{ xs: 2, sm: 3 }}>
      <Section id={`headline-${ref}`} title="Headline" aside={`${arm.current.label}${matched} · ${arm.comparedQuestions} questions judged on both sides`}>
        <DeltaList rows={headline} firstHeader="Metric" label={`Headline of ${arm.current.label}`} />
      </Section>
      <Section id={`categories-${ref}`} title="By category" aside="Accuracy">
        {categories.length === 0 ? (
          <EmptyState title="No category to compare" />
        ) : (
          <DeltaList rows={categories} firstHeader="Category" label={`Accuracy by category of ${arm.current.label}`} />
        )}
      </Section>
      <Section id={`flipped-${ref}`} title="Questions that changed" aside="All trials passing on one side and not on the other">
        <Box sx={{ display: 'grid', gap: { xs: 3, lg: 3 }, gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'repeat(2, minmax(0, 1fr))' } }}>
          <FlippedList
            id={`fixed-${ref}`}
            title="Fixed"
            rows={arm.flipped.fixed}
            currentId={currentId}
            baselineId={baselineId}
            questionText={questionText}
            empty="No question went from failing to passing."
          />
          <FlippedList
            id={`broken-${ref}`}
            title="Broken"
            rows={arm.flipped.broken}
            currentId={currentId}
            baselineId={baselineId}
            questionText={questionText}
            empty="No question went from passing to failing."
          />
        </Box>
      </Section>
    </Stack>
  );
}
