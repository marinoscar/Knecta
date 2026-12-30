// `/admin/settings/benchmarks/:id/compare/:baseline` (issue #254,
// docs/specs/BENCHMARKS.md §10, §11.4; mock docs/benchmarks/mocks/04-compare-with-baseline.html):
// what changed against a baseline. The two sides; per matched arm the headline
// metrics and accuracy by category with a change chip each (Better, Worse,
// Within noise, No change); the questions fixed and broken, linking to a trial
// on both sides; commit, semantics and settings differences; unmatched arms.
// Every figure, delta and noise flag is the API's. Reading needs
// `benchmarks:read` (the Benchmarks card's guard); "Set as baseline" needs
// `benchmarks:run`. Benchmarks of different suites answer 409
// `BENCHMARK_SUITE_MISMATCH`, shown as its own state.
import BookmarkAddedOutlinedIcon from '@mui/icons-material/BookmarkAddedOutlined';
import BookmarkBorderIcon from '@mui/icons-material/BookmarkBorder';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import { MenuItem, Stack, TextField, Typography } from '@mui/material';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';

import { ArmComparison } from '../../components/benchmarks/compare/ArmComparison';
import { CompareDifferences, UnmatchedArms } from '../../components/benchmarks/compare/CompareDifferences';
import { CompareSideCards } from '../../components/benchmarks/compare/CompareSideCards';
import { armTextOf } from '../../components/benchmarks/format';
import { benchmarkPath } from '../../components/benchmarks/paths';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { useBenchmarkSuiteTitles } from '../../hooks/useBenchmarkSuiteTitles';
import { usePermissions } from '../../hooks/usePermissions';
import { ApiError } from '../../services/api';
import { getBenchmark, getBenchmarkComparison, getBenchmarkSuiteQuestions, setBenchmarkBaseline } from '../../services/benchmarks';
import type { BenchmarkArmSummary, BenchmarkCompareArm, BenchmarkComparison } from '../../types/benchmarks';
import { CardSkeleton, EmptyState, ErrorBanner, ListSkeleton, PageContainer, PageHeader, StatusChip, useBreakpoint, type PageAction } from '../../ui';

/** A refused comparison: the suite mismatch has its own state; anything else is a banner with Retry. */
interface LoadError {
  message: string;
  suiteMismatch: boolean;
}

function message(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

/** The comparison names an arm by its label only: the display name of its model comes from the arms of its benchmark. */
function withModelNames(c: BenchmarkComparison, current?: readonly BenchmarkArmSummary[], baseline?: readonly BenchmarkArmSummary[]): BenchmarkComparison {
  const named = (arms?: readonly BenchmarkArmSummary[]) => (arm: BenchmarkCompareArm) => ({ ...arm, label: armTextOf(arms, arm.ref, arm.label) });
  return {
    ...c,
    arms: c.arms.map((a) => ({ ...a, current: named(current)(a.current), baseline: named(baseline)(a.baseline) })),
    unmatchedArms: { current: c.unmatchedArms.current.map(named(current)), baseline: c.unmatchedArms.baseline.map(named(baseline)) },
  };
}

export default function BenchmarkComparePage() {
  const { id = '', baseline = '' } = useParams<{ id: string; baseline: string }>();
  const suiteTitles = useBenchmarkSuiteTitles();
  const { isPhone } = useBreakpoint();
  const { hasPermission } = usePermissions();
  const canRun = hasPermission('benchmarks:run');
  const { succeed, fail, feedback } = useSaveFeedback();

  const [comparison, setComparison] = useState<BenchmarkComparison | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  const [benchmarkName, setBenchmarkName] = useState<string | null>(null);
  const [storedBaseline, setStoredBaseline] = useState<string | null | undefined>(undefined);
  const [questionText, setQuestionText] = useState<Record<string, string>>({});
  const [armRef, setArmRef] = useState('');
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setError(null);
    const [c, b, other] = await Promise.allSettled([getBenchmarkComparison(id, baseline), getBenchmark(id), getBenchmark(baseline)]);
    if (!mounted.current) return;
    if (b.status === 'fulfilled') {
      setBenchmarkName(b.value.name);
      setStoredBaseline(b.value.baselineId ?? null);
    }
    if (c.status === 'rejected') {
      const err = c.reason;
      setComparison(null);
      setError({
        message: message(err, 'Could not compare the benchmarks'),
        suiteMismatch: err instanceof ApiError && err.code === 'BENCHMARK_SUITE_MISMATCH',
      });
      return;
    }
    setComparison(withModelNames(c.value, b.status === 'fulfilled' ? b.value.arms : undefined, other.status === 'fulfilled' ? other.value.arms : undefined));
    setArmRef((current) => (c.value.arms.some((a) => a.current.ref === current) ? current : c.value.arms[0]?.current.ref ?? ''));
    // The question texts are a convenience: without them a question reads as its id.
    getBenchmarkSuiteQuestions(c.value.current.suiteKey)
      .then((q) => mounted.current && setQuestionText(Object.fromEntries(q.questions.map((x) => [x.id, x.question]))))
      .catch(() => undefined);
  }, [id, baseline]);

  useEffect(() => {
    setComparison(null);
    void load();
  }, [load]);

  const isBaseline = storedBaseline === baseline;
  const saveBaseline = async () => {
    setSaving(true);
    try {
      const updated = await setBenchmarkBaseline(id, baseline);
      setStoredBaseline(updated?.baselineId ?? baseline);
      succeed('Baseline saved: Compare opens it next time');
    } catch (err) {
      fail(err, 'Could not save the baseline');
    } finally {
      setSaving(false);
    }
  };

  const arm = useMemo(() => comparison?.arms.find((a) => a.current.ref === armRef) ?? comparison?.arms[0] ?? null, [comparison, armRef]);
  const back = { to: benchmarkPath(id), label: benchmarkName ?? comparison?.current.name ?? 'Benchmark' };
  const primary: PageAction = {
    key: 'set-baseline',
    label: isBaseline ? 'Saved as baseline' : 'Set as baseline',
    Icon: isBaseline ? BookmarkAddedOutlinedIcon : BookmarkBorderIcon,
    onClick: () => void saveBaseline(),
    disabled: saving || isBaseline || !comparison,
    hidden: !canRun || !!error?.suiteMismatch,
  };

  const withheld = !!comparison && (comparison.current.headlineWithheld || comparison.baseline.headlineWithheld);
  const matchedCurrent = comparison?.arms.map((a) => a.current) ?? [];
  const matchedBaseline = comparison?.arms.map((a) => a.baseline) ?? [];

  return (
    <PageContainer width="wide">
      <PageHeader
        title="Compare with baseline"
        subtitle={comparison ? `${comparison.current.name} against ${comparison.baseline.name}` : undefined}
        back={isPhone ? undefined : back}
        primary={primary}
      >
        {isBaseline && comparison && <StatusChip status="ready" label="The saved baseline of this benchmark" />}
      </PageHeader>

      {error ? (
        error.suiteMismatch ? (
          <EmptyState
            Icon={CompareArrowsIcon}
            title="These benchmarks cannot be compared"
            body={`They ran different suites or suite versions: ${error.message} Compare benchmarks of the same suite and version.`}
            action={{ key: 'back', label: 'Back to the benchmark', to: benchmarkPath(id) }}
          />
        ) : (
          <ErrorBanner error={error.message} onRetry={() => void load()} />
        )
      ) : !comparison ? (
        <Stack spacing={2}>
          <CardSkeleton />
          <ListSkeleton rows={6} />
        </Stack>
      ) : (
        <Stack spacing={{ xs: 2, sm: 3 }}>
          <CompareSideCards
            baseline={comparison.baseline}
            current={comparison.current}
            baselineArms={[...matchedBaseline, ...comparison.unmatchedArms.baseline]}
            currentArms={[...matchedCurrent, ...comparison.unmatchedArms.current]}
            suites={suiteTitles}
          />

          {comparison.arms.length === 0 ? (
            <EmptyState title="No arm in common" body="No arm of this benchmark has the same reference or label as an arm of the baseline, so there is nothing to compare." />
          ) : (
            <>
              {comparison.arms.length > 1 && (
                <TextField
                  select
                  size="small"
                  label="Arm"
                  value={arm?.current.ref ?? ''}
                  onChange={(e) => setArmRef(e.target.value)}
                  sx={{ maxWidth: { sm: 360 } }}
                  helperText={`${comparison.arms.length} arms matched; one is shown at a time.`}
                >
                  {comparison.arms.map((a) => (
                    <MenuItem key={a.current.ref} value={a.current.ref}>
                      {a.current.label}
                    </MenuItem>
                  ))}
                </TextField>
              )}
              {arm && <ArmComparison arm={arm} currentId={comparison.current.id} baselineId={comparison.baseline.id} headlineWithheld={withheld} questionText={questionText} />}
            </>
          )}

          <CompareDifferences comparison={comparison} />
          <UnmatchedArms unmatched={comparison.unmatchedArms} />

          <Typography variant="body2" color="text.secondary">
            A change is within noise when the two 95% intervals overlap (accuracy, all trials pass) or the relative change is under 5% (other figures). It is
            never coloured as a win or a loss.
          </Typography>
        </Stack>
      )}
      {feedback}
    </PageContainer>
  );
}
