// `/admin/settings/benchmarks/:id` (issue #253, docs/specs/BENCHMARKS.md §9,
// §11.3; mock docs/benchmarks/mocks/03-benchmark-detail.html): who won, where
// it fails and what it cost. Renders the API's figures only; computes no metric.
// Reads need `benchmarks:read` (the Benchmarks card's gate); Cancel, Delete and
// Run again need `benchmarks:run`. Polls every 5 s while queued or running.
// The trial and compare pages (#254) are reached through `../paths.ts`.
import CancelOutlinedIcon from '@mui/icons-material/CancelOutlined';
import CompareArrowsIcon from '@mui/icons-material/CompareArrows';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import ReplayIcon from '@mui/icons-material/Replay';
import { Alert, Checkbox, Chip, FormControlLabel, Stack, Typography } from '@mui/material';
import { Fragment, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';

import { benchmarkStatusChip } from '../../components/benchmarks/BenchmarksTable';
import { BenchmarkChartsSection } from '../../components/benchmarks/detail/BenchmarkChartsSection';
import { BenchmarkLeaderboard } from '../../components/benchmarks/detail/BenchmarkLeaderboard';
import { BenchmarkSummaryStrip } from '../../components/benchmarks/detail/BenchmarkSummaryStrip';
import { BenchmarkTrialsList, NO_TRIAL_FILTERS, type TrialFilters } from '../../components/benchmarks/detail/BenchmarkTrialsList';
import { NotAlwaysPassedList } from '../../components/benchmarks/detail/NotAlwaysPassedList';
import { QuestionGrid } from '../../components/benchmarks/detail/QuestionGrid';
import { useArms } from '../../components/benchmarks/detail/arms';
import { formatElapsed, suiteName, type SuiteTitle } from '../../components/benchmarks/format';
import { benchmarkComparePath, runAgainPath } from '../../components/benchmarks/paths';
import { SemanticsChip } from '../../components/benchmarks/suite/SuiteBenchmarksList';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { useBenchmarkDetail } from '../../hooks/useBenchmarkDetail';
import { useBenchmarkSuiteTitles } from '../../hooks/useBenchmarkSuiteTitles';
import { usePermissions } from '../../hooks/usePermissions';
import { cancelBenchmark, deleteBenchmark, exportBenchmark } from '../../services/benchmarks';
import type { BenchmarkDetail, BenchmarkExportFormat } from '../../types/benchmarks';
import { CATCHES_UP, CardSkeleton, ConnectionNotice, ErrorBanner, ListSkeleton, PageContainer, PageHeader, StatusChip, useBreakpoint, useConfirm, type PageAction, DateTime, formatDateTime, toValidDate, useDisplayTimeZone } from '../../ui';
import { BENCHMARKS_PATH } from './BenchmarksPage';

const BACK = { to: BENCHMARKS_PATH, label: 'Benchmarks' };

/** The "Also delete its trial chats" choice inside the delete confirmation. */
function DeleteChatsOption({ choice }: { choice: MutableRefObject<boolean> }) {
  const [checked, setChecked] = useState(choice.current);
  return (
    <>
      <Typography variant="body2" color="text.secondary">
        Deletes the benchmark, its trials and its scorecard. This cannot be undone.
      </Typography>
      <FormControlLabel
        sx={{ mt: 1, minHeight: 44 }}
        control={
          <Checkbox
            checked={checked}
            onChange={(e) => {
              choice.current = e.target.checked;
              setChecked(e.target.checked);
            }}
          />
        }
        label="Also delete the chats its trials ran in"
      />
    </>
  );
}

/**
 * "Suite Knecta fixture v3 · 83 questions · 3 arms · 3 trials each · commit 1473ff3 · started Dec 21, 2026, 09:14 · 1 h 52 min";
 * a public pack adds "hints given to every arm" or "no hints" after the trials.
 */
function factsLine(b: BenchmarkDetail, questions: number | null, suites: readonly SuiteTitle[] | undefined): ReactNode {
  const parts: ReactNode[] = [`Suite ${suiteName(suites, b.suiteKey, b.suiteVersion)}`];
  if (questions !== null) parts.push(`${questions} ${questions === 1 ? 'question' : 'questions'}`);
  parts.push(`${b.arms.length} ${b.arms.length === 1 ? 'arm' : 'arms'}`);
  if (b.trialsPerQuestion) parts.push(`${b.trialsPerQuestion} ${b.trialsPerQuestion === 1 ? 'trial' : 'trials'} each`);
  // BM.29 (#300): a public pack's hints setting, only when the config records it.
  if (b.hints === true) parts.push('hints given to every arm');
  else if (b.hints === false) parts.push('no hints');
  parts.push(b.commit ? `commit ${b.commit.slice(0, 7)}` : 'commit not recorded');
  if (toValidDate(b.startedAt)) {
    parts.push(
      <>
        started <DateTime value={b.startedAt} />
      </>,
    );
  }
  if (b.startedAt) {
    const end = b.completedAt ? new Date(b.completedAt).getTime() : Date.now();
    const ms = end - new Date(b.startedAt).getTime();
    if (Number.isFinite(ms) && ms >= 0) parts.push(b.completedAt ? formatElapsed(ms) : `running for ${formatElapsed(ms)}`);
  }
  return parts.map((part, i) => (
    <Fragment key={i}>
      {i > 0 && ' · '}
      {part}
    </Fragment>
  ));
}

/** Saves a downloaded file. */
function saveFile(blob: Blob, filename: string) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(url);
}

export default function BenchmarkDetailPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { isPhone } = useBreakpoint();
  const timeZone = useDisplayTimeZone();
  const { hasPermission } = usePermissions();
  const { benchmark, scorecard, questionText, compareCandidates, live, failing, reload } = useBenchmarkDetail(id);
  const suiteTitles = useBenchmarkSuiteTitles();
  const { succeed, fail, feedback } = useSaveFeedback();
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trialFilters, setTrialFilters] = useState<TrialFilters>(NO_TRIAL_FILTERS);
  const trialsRef = useRef<HTMLElement>(null);
  const deleteChats = useRef(false);

  const canRun = hasPermission('benchmarks:run');
  const b = benchmark.data;
  const card = scorecard.data;
  const arms = useArms(b?.arms, card);
  const questions = useMemo(() => (card ? new Set(card.matrix.map((r) => r.questionId)).size : null), [card]);

  const doExport = async (format: BenchmarkExportFormat) => {
    try {
      const file = await exportBenchmark(id, format);
      saveFile(file.blob, file.filename);
      succeed(`Exported as ${format.toUpperCase()}`);
    } catch (err) {
      fail(err, 'Export failed');
    }
  };

  const cancel = async () => {
    const ok = await confirm({
      title: 'Cancel this benchmark?',
      body: 'Trials that have not run are skipped. The trials already judged, and their scorecard, are kept.',
      confirmLabel: 'Cancel benchmark',
      cancelLabel: 'Keep running',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    setActionError(null);
    try {
      await cancelBenchmark(id);
      succeed('Benchmark cancelled');
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : 'Could not cancel the benchmark');
    } finally {
      setBusy(false);
      await reload();
    }
  };

  const remove = async () => {
    deleteChats.current = false;
    const ok = await confirm({
      title: 'Delete this benchmark?',
      body: <DeleteChatsOption choice={deleteChats} />,
      confirmLabel: 'Delete',
      destructive: true,
    });
    if (!ok) return;
    setBusy(true);
    setActionError(null);
    try {
      await deleteBenchmark(id, { deleteChats: deleteChats.current });
      navigate(BENCHMARKS_PATH, { replace: true });
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : 'Could not delete the benchmark');
      setBusy(false);
    }
  };

  const openTrials = (questionId: string, armRef: string) => {
    setTrialFilters({ ...NO_TRIAL_FILTERS, question: questionId, arm: armRef });
    trialsRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    trialsRef.current?.focus({ preventScroll: true });
  };

  // ─── Header ────────────────────────────────────────────────────────────────
  const primary: PageAction = { key: 'run-again', label: 'Run again', Icon: ReplayIcon, to: runAgainPath(id), hidden: !canRun || !b };
  const actions: PageAction[] = [
    {
      key: 'compare',
      label: 'Compare with…',
      Icon: CompareArrowsIcon,
      hidden: !b,
      disabled: live,
      menu: compareCandidates.map((o) => ({ key: o.id, label: [o.name, toValidDate(o.startedAt ?? o.createdAt) ? formatDateTime(o.startedAt ?? o.createdAt, { timeZone }) : null].filter(Boolean).join(' · '), to: benchmarkComparePath(id, o.id) })),
    },
    {
      key: 'export',
      label: 'Export',
      Icon: FileDownloadOutlinedIcon,
      hidden: !b,
      menu: [
        { key: 'json', label: 'JSON', onClick: () => void doExport('json') },
        { key: 'csv', label: 'CSV', onClick: () => void doExport('csv') },
      ],
    },
    { key: 'cancel', label: 'Cancel', Icon: CancelOutlinedIcon, onClick: () => void cancel(), hidden: !canRun || !live, disabled: busy, color: 'error' },
    { key: 'delete', label: 'Delete', Icon: DeleteOutlineIcon, onClick: () => void remove(), hidden: !canRun || !b || live, disabled: busy, color: 'error' },
  ];

  const chip = b ? benchmarkStatusChip(b) : null;
  const title = b?.name ?? (benchmark.error ? 'Benchmark' : 'Loading benchmark…');

  return (
    <PageContainer width="wide">
      <PageHeader title={title} back={isPhone ? undefined : BACK} primary={primary} actions={actions}>
        {b && chip && (
          <>
            <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
              <StatusChip status={chip.status} label={chip.label} />
              <SemanticsChip state={b.semanticsState} />
              {card?.arms.some((a) => a.ranking.provisional) && <Chip size="small" variant="outlined" label="Provisional: fewer than 30 judged trials" />}
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
              {factsLine(b, questions, suiteTitles)}
            </Typography>
            {live && (
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                Updating every 5 seconds while the benchmark is {b.status}.
              </Typography>
            )}
          </>
        )}
      </PageHeader>

      <ErrorBanner error={actionError} onClose={() => setActionError(null)} />
      {failing && <ConnectionNotice>This does not stop the benchmark. {CATCHES_UP}</ConnectionNotice>}

      {!b ? (
        benchmark.error ? (
          <ErrorBanner error={benchmark.error} onRetry={() => void reload()} />
        ) : (
          <Stack spacing={2}>
            <CardSkeleton />
            <ListSkeleton rows={4} />
          </Stack>
        )
      ) : (
        <Stack spacing={{ xs: 2, sm: 3 }}>
          {benchmark.error && <ErrorBanner error={benchmark.error} onRetry={() => void reload()} />}
          {b.status === 'queued' && <Alert severity="info">Queued: the benchmark starts when the runner is free. Trials run one at a time.</Alert>}
          {b.status === 'failed' && (
            <Alert severity="error">
              This benchmark stopped with an error{b.errorMessage ? `: ${b.errorMessage}` : '.'} The trials it judged are kept below.
            </Alert>
          )}
          {b.status === 'cancelled' && (
            <Alert severity="info">
              Cancelled
              {toValidDate(b.cancelledAt) && (
                <>
                  {' on '}
                  <DateTime value={b.cancelledAt} />
                </>
              )}
              . Trials that had not run were skipped; the judged ones are kept below.
            </Alert>
          )}

          <BenchmarkSummaryStrip benchmark={b} scorecard={card} arms={arms} />

          {scorecard.error && <ErrorBanner error={scorecard.error} onRetry={() => void reload()} />}
          {card ? (
            <>
              {card.arms.length > 0 && <BenchmarkLeaderboard scorecard={card} arms={arms} />}
              <BenchmarkChartsSection scorecard={card} arms={arms} />
              {card.matrix.length > 0 && <QuestionGrid scorecard={card} arms={arms} questionText={questionText} onOpen={openTrials} />}
              <NotAlwaysPassedList benchmarkId={id} scorecard={card} arms={arms} questionText={questionText} />
            </>
          ) : scorecard.error ? null : (
            <Stack spacing={2}>
              <CardSkeleton />
              <CardSkeleton />
            </Stack>
          )}

          <BenchmarkTrialsList
            ref={trialsRef}
            benchmarkId={id}
            arms={arms}
            categories={card?.categories ?? []}
            questionText={questionText}
            filters={trialFilters}
            onFiltersChange={setTrialFilters}
            refreshKey={live ? card?.computedAt : undefined}
          />
        </Stack>
      )}
      {feedback}
    </PageContainer>
  );
}
