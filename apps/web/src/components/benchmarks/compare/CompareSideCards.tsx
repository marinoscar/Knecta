// The two sides of a comparison (issue #254): the baseline and this
// benchmark, each with its name (a link to it), suite, arms, commit, semantics
// state and start date; a withheld headline says so on its side.
import { Alert, Box, Link, Paper, Stack, Typography } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { BenchmarkCompareArm, BenchmarkCompareSide, BenchmarkSemanticsState } from '../../../types/benchmarks';
import { suiteName, type SuiteTitle } from '../format';
import { benchmarkPath } from '../paths';
import { SemanticsChip } from '../suite/SuiteBenchmarksList';
import { DateTime, toValidDate } from '../../../ui';

const MODE = { ontology: 'Ontology', schema_only: 'Schema only' } as const;

/** "Ontology · gpt-5.5" for one arm; "3 arms" for several. */
export function armsText(arms: readonly BenchmarkCompareArm[]): string {
  if (arms.length === 1) return `${MODE[arms[0].mode]} · ${arms[0].label}`;
  return `${arms.length} arms`;
}

function SideCard({ heading, side, arms, suites }: { heading: string; side: BenchmarkCompareSide; arms: readonly BenchmarkCompareArm[]; suites?: readonly SuiteTitle[] }) {
  const facts = [
    `Suite ${suiteName(suites, side.suiteKey, side.suiteVersion)}`,
    arms.length > 0 ? armsText(arms) : null,
    side.commit ? `commit ${side.commit.slice(0, 7)}` : 'commit not recorded',
  ].filter(Boolean);
  const ranAt = side.startedAt ?? side.completedAt;
  return (
    <Paper variant="outlined" component="section" aria-label={heading} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }}>
      <Typography variant="overline" color="text.secondary" component="h2">
        {heading}
      </Typography>
      <Link component={RouterLink} to={benchmarkPath(side.id)} variant="subtitle1" sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>
        {side.name}
      </Link>
      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
        {facts.join(' · ')}
        {toValidDate(ranAt) && (
          <>
            {' · '}
            <DateTime value={ranAt} format="date" />
          </>
        )}
      </Typography>
      <Stack direction="row" spacing={1} sx={{ mt: 1, alignItems: 'center' }}>
        <Typography variant="body2" color="text.secondary">
          Semantics
        </Typography>
        <SemanticsChip state={side.semanticsState as BenchmarkSemanticsState | null} />
      </Stack>
      {side.headlineWithheld && (
        <Alert severity="warning" sx={{ mt: 1.5 }}>
          Headline withheld{side.headlineWithheldReason ? `: ${side.headlineWithheldReason}` : ''}. Its accuracy figures are not compared.
        </Alert>
      )}
    </Paper>
  );
}

export interface CompareSideCardsProps {
  baseline: BenchmarkCompareSide;
  current: BenchmarkCompareSide;
  baselineArms: readonly BenchmarkCompareArm[];
  currentArms: readonly BenchmarkCompareArm[];
  /** Suite titles (an ontology suite's is its ontology's name); the key is shown without them. */
  suites?: readonly SuiteTitle[];
}

export function CompareSideCards({ baseline, current, baselineArms, currentArms, suites }: CompareSideCardsProps) {
  return (
    <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' } }}>
      <SideCard heading="Baseline" side={baseline} arms={baselineArms} suites={suites} />
      <SideCard heading="This benchmark" side={current} arms={currentArms} suites={suites} />
    </Box>
  );
}
