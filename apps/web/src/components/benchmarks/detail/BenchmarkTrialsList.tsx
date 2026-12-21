// The trials of a benchmark (issue #253): `GET /api/benchmarks/:id/trials` in
// run order, filtered by arm, category, verdict and question, 50 at a time with
// "Load more". Each row opens the trial (`/…/trials/:trialId`, the trial page of #254).
import CloseIcon from '@mui/icons-material/Close';
import { Box, Button, Chip, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { forwardRef, useCallback, useEffect, useRef, useState } from 'react';
import { Link as RouterLink, useNavigate } from 'react-router-dom';

import { getBenchmarkTrials } from '../../../services/benchmarks';
import type { BenchmarkTrialVerdict } from '../../../types/benchmark-scorecard';
import type { BenchmarkTrialSummary, BenchmarkTrialsQuery } from '../../../types/benchmarks';
import { ErrorBanner, ListSkeleton, ResponsiveList, StatusChip, type Column } from '../../../ui';
import { formatLatency, formatUsdSmall, reasonText } from '../format';
import { benchmarkTrialPath } from '../paths';
import { swatchSx, type ArmInfo } from './arms';

export const TRIALS_PAGE_SIZE = 50;

export interface TrialFilters {
  arm: string;
  category: string;
  verdict: '' | BenchmarkTrialVerdict;
  question: string;
}

export const NO_TRIAL_FILTERS: TrialFilters = { arm: '', category: '', verdict: '', question: '' };

const VERDICTS: Array<{ value: BenchmarkTrialVerdict; label: string }> = [
  { value: 'pass', label: 'Pass' },
  { value: 'fail', label: 'Fail' },
  { value: 'error', label: 'Error' },
  { value: 'skipped', label: 'Skipped' },
];

/** A trial's verdict, or its status before it has one, as a StatusChip. */
export function trialChip(t: Pick<BenchmarkTrialSummary, 'status' | 'verdict'>): { status: string; label: string } {
  switch (t.verdict) {
    case 'pass':
      return { status: 'completed', label: 'Pass' };
    case 'fail':
      return { status: 'failed', label: 'Fail' };
    case 'error':
      return { status: 'error', label: 'Error' };
    case 'skipped':
      return { status: 'cancelled', label: 'Skipped' };
    default:
      if (t.status === 'running') return { status: 'running', label: 'Running' };
      if (t.status === 'skipped') return { status: 'cancelled', label: 'Skipped' };
      return { status: 'queued', label: 'Pending' };
  }
}

export interface BenchmarkTrialsListProps {
  benchmarkId: string;
  arms: ArmInfo[];
  categories: string[];
  questionText: Record<string, string>;
  filters: TrialFilters;
  onFiltersChange: (filters: TrialFilters) => void;
  /** Changes when the scorecard reloads (a live benchmark): the loaded trials reload too. */
  refreshKey?: string;
}

export const BenchmarkTrialsList = forwardRef<HTMLElement, BenchmarkTrialsListProps>(function BenchmarkTrialsList(
  { benchmarkId, arms, categories, questionText, filters, onFiltersChange, refreshKey },
  ref,
) {
  const navigate = useNavigate();
  const [items, setItems] = useState<BenchmarkTrialSummary[] | undefined>(undefined);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const loaded = useRef(0);
  const request = useRef(0);

  const query = useCallback(
    (page: number, pageSize: number): BenchmarkTrialsQuery => ({
      page,
      pageSize,
      ...(filters.arm ? { arm: filters.arm } : {}),
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.verdict ? { verdict: filters.verdict } : {}),
      ...(filters.question ? { question: filters.question } : {}),
    }),
    [filters],
  );

  // First page on a filter change; the loaded rows again (up to 200) on a refresh.
  const load = useCallback(
    async (keep: boolean) => {
      const id = ++request.current;
      const size = keep ? Math.min(200, Math.max(TRIALS_PAGE_SIZE, loaded.current)) : TRIALS_PAGE_SIZE;
      try {
        const res = await getBenchmarkTrials(benchmarkId, query(1, size));
        if (id !== request.current) return;
        loaded.current = res.items.length;
        setItems(res.items);
        setTotal(res.total);
        setError(null);
      } catch (err) {
        if (id !== request.current) return;
        setError(err instanceof Error && err.message ? err.message : 'Could not load the trials');
      }
    },
    [benchmarkId, query],
  );

  useEffect(() => {
    setItems(undefined);
    loaded.current = 0;
    void load(false);
  }, [load]);

  const firstRefresh = useRef(true);
  useEffect(() => {
    if (firstRefresh.current) {
      firstRefresh.current = false;
      return;
    }
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const loadMore = async () => {
    if (!items) return;
    setLoadingMore(true);
    const id = ++request.current;
    try {
      // Pages of 50: the next page is the loaded count / 50 + 1 (the loaded count is a multiple of 50 here).
      const res = await getBenchmarkTrials(benchmarkId, query(Math.floor(items.length / TRIALS_PAGE_SIZE) + 1, TRIALS_PAGE_SIZE));
      if (id !== request.current) return;
      const next = [...items, ...res.items.filter((t) => !items.some((i) => i.id === t.id))];
      loaded.current = next.length;
      setItems(next);
      setTotal(res.total);
    } catch (err) {
      if (id === request.current) setError(err instanceof Error && err.message ? err.message : 'Could not load more trials');
    } finally {
      setLoadingMore(false);
    }
  };

  const armOf = (ref: string) => arms.find((a) => a.ref === ref);
  const set = (patch: Partial<TrialFilters>) => onFiltersChange({ ...filters, ...patch });
  const question = (t: BenchmarkTrialSummary) => questionText[t.questionId] ?? t.questionId;
  const open = (t: BenchmarkTrialSummary) => navigate(benchmarkTrialPath(benchmarkId, t.id));

  const armText = (t: BenchmarkTrialSummary) => {
    const a = armOf(t.armRef);
    return (
      <Stack direction="row" spacing={0.75} sx={{ alignItems: 'center', minWidth: 0 }}>
        <Box component="span" aria-hidden sx={swatchSx(a?.color ?? 'transparent', 10)} />
        <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
          {a ? `${a.letter} · ` : ''}
          {t.armLabel}
        </Typography>
      </Stack>
    );
  };
  const verdict = (t: BenchmarkTrialSummary) => {
    const chip = trialChip(t);
    return <StatusChip status={chip.status} label={chip.label} />;
  };

  const columns: Column<BenchmarkTrialSummary>[] = [
    {
      key: 'question',
      header: 'Question',
      render: (t) => (
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="body2" component={RouterLink} to={benchmarkTrialPath(benchmarkId, t.id)} sx={{ color: 'inherit', textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}>
            {question(t)}
          </Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            {t.category} · attempt {t.trialIndex + 1}
          </Typography>
        </Box>
      ),
    },
    { key: 'arm', header: 'Arm', render: armText },
    { key: 'verdict', header: 'Verdict', render: verdict, width: 120 },
    {
      key: 'reason',
      header: 'Reason',
      render: (t) => (
        <Typography variant="body2" color={t.failureReason ? 'text.primary' : 'text.secondary'} sx={{ whiteSpace: 'normal', maxWidth: 280, overflowWrap: 'anywhere' }}>
          {reasonText(t.failureReason) ?? '—'}
        </Typography>
      ),
      hideBelow: 'lg',
    },
    { key: 'duration', header: 'Duration', align: 'right', render: (t) => <Typography variant="body2">{formatLatency(t.durationMs) ?? '—'}</Typography> },
    { key: 'cost', header: 'Cost', align: 'right', render: (t) => <Typography variant="body2">{formatUsdSmall(t.costUsd, !t.costKnown) ?? '—'}</Typography>, hideBelow: 'lg' },
  ];

  const renderCard = (t: BenchmarkTrialSummary) => (
    <Paper variant="outlined" sx={{ p: 2, minWidth: 0 }}>
      <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between', alignItems: 'flex-start', mb: 1 }}>
        <Typography variant="subtitle2" component="h3" sx={{ overflowWrap: 'anywhere' }}>
          {question(t)}
        </Typography>
        {verdict(t)}
      </Stack>
      {armText(t)}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
        {t.category} · attempt {t.trialIndex + 1}
        {formatLatency(t.durationMs) ? ` · ${formatLatency(t.durationMs)}` : ''}
      </Typography>
      {t.failureReason && (
        <Typography variant="body2" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
          {reasonText(t.failureReason)}
        </Typography>
      )}
      <Button component={RouterLink} to={benchmarkTrialPath(benchmarkId, t.id)} size="small" sx={{ mt: 1, minHeight: 44 }}>
        Open trial
      </Button>
    </Paper>
  );

  return (
    <Paper ref={ref} variant="outlined" component="section" aria-labelledby="trials-title" tabIndex={-1} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0, outline: 'none' }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ justifyContent: 'space-between', alignItems: { sm: 'baseline' }, mb: 2 }}>
        <Typography id="trials-title" variant="h6" component="h2">
          Trials
        </Typography>
        {items && (
          <Typography variant="body2" color="text.secondary" aria-live="polite">
            Showing {items.length} of {total}
          </Typography>
        )}
      </Stack>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} useFlexGap sx={{ mb: 2, flexWrap: 'wrap', alignItems: { sm: 'center' } }}>
        <TextField select size="small" label="Arm" value={filters.arm} onChange={(e) => set({ arm: e.target.value })} sx={{ minWidth: 180 }}>
          <MenuItem value="">All arms</MenuItem>
          {arms.map((a) => (
            <MenuItem key={a.ref} value={a.ref}>
              {a.letter} · {a.label}
            </MenuItem>
          ))}
        </TextField>
        <TextField select size="small" label="Category" value={filters.category} onChange={(e) => set({ category: e.target.value })} sx={{ minWidth: 180 }}>
          <MenuItem value="">All categories</MenuItem>
          {categories.map((c) => (
            <MenuItem key={c} value={c}>
              {c}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          select
          size="small"
          label="Verdict"
          value={filters.verdict}
          onChange={(e) => set({ verdict: e.target.value as TrialFilters['verdict'] })}
          sx={{ minWidth: 160 }}
        >
          <MenuItem value="">Any verdict</MenuItem>
          {VERDICTS.map((v) => (
            <MenuItem key={v.value} value={v.value}>
              {v.label}
            </MenuItem>
          ))}
        </TextField>
        {filters.question && (
          <Chip
            label={`Question: ${questionText[filters.question] ?? filters.question}`}
            onDelete={() => set({ question: '' })}
            deleteIcon={<CloseIcon aria-label="Clear the question filter" />}
            sx={{ maxWidth: '100%' }}
          />
        )}
      </Stack>
      <ErrorBanner error={error} onRetry={() => void load(false)} />
      {items === undefined ? (
        error ? null : <ListSkeleton rows={4} />
      ) : items.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          No trial matches these filters.
        </Typography>
      ) : (
        <ResponsiveList
          items={items}
          columns={columns}
          renderCard={renderCard}
          getKey={(t) => t.id}
          onRowClick={open}
          aria-label="Trials"
          getLabel={question}
          footer={
            items.length < total ? (
              <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}>
                <Button variant="outlined" onClick={() => void loadMore()} disabled={loadingMore} sx={{ minHeight: 44 }}>
                  {loadingMore ? 'Loading…' : 'Load more'}
                </Button>
              </Box>
            ) : null
          }
        />
      )}
    </Paper>
  );
});
