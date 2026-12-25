// `/admin/settings/benchmarks/suites/:key` (issue #251, docs/specs/BENCHMARKS.md §5, §11.6):
// one suite's four layers, what changed from factory, the benchmarks run on it,
// and Restore factory settings. Reads need `benchmarks:read` (the Benchmarks
// card's gate); Restore, Reload data and Install need `benchmarks:run` and
// `ontologies:write`; Run benchmark needs `benchmarks:run`. Restore and Reload
// are disabled while a benchmark on the suite is queued or running. Polls every
// 5 s while an operation on the suite runs, whose steps it shows (#829), or a benchmark is live.
// Rebuild (#696) runs in the background: the page follows the build until it ends.
// Generated semantics (BM.28, #295): the suite's generated variant with Generate,
// Regenerate and Delete (`GeneratedSemanticsSection`, spec §4.3).
import InsightsOutlinedIcon from '@mui/icons-material/InsightsOutlined';
import PlayArrowIcon from '@mui/icons-material/PlayArrow';
import RestoreIcon from '@mui/icons-material/Restore';
import ListAltOutlinedIcon from '@mui/icons-material/ListAltOutlined';
import { Button, Chip, Paper, Stack, Typography } from '@mui/material';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';

import { GeneratedSemanticsSection } from '../../components/benchmarks/suite/GeneratedSemanticsSection';
import { SuiteBenchmarksList } from '../../components/benchmarks/suite/SuiteBenchmarksList';
import { SuiteChangesTable } from '../../components/benchmarks/suite/SuiteChangesTable';
import { SuiteLayerCards } from '../../components/benchmarks/suite/SuiteLayerCards';
import { SuiteQuestionsDialog } from '../../components/benchmarks/suite/SuiteQuestionsDialog';
import { SuiteFailurePanel, SuiteInstallPanel, SuiteOperationProgress } from '../../components/benchmarks/suite/SuiteStatusPanels';
import { buildDoneText, buildStartError, cardTitle, disabledQueriesText, rebuildReport, uncheckedQueriesText } from '../../components/ontologies/build/buildText';
import { isOntologyDeleting } from '../../components/ontologies/deletion/deletionText';
import { suiteStateChip } from '../../components/benchmarks/format';
import { jobOfState } from '../../components/benchmarks/jobs/benchmarkJobText';
import { suiteRetry } from '../../components/benchmarks/jobs/retrySuiteJob';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { useBenchmarkSuite } from '../../hooks/useBenchmarkSuite';
import { isSuiteInstalled } from '../../hooks/useBenchmarksOverview';
import { usePermissions } from '../../hooks/usePermissions';
import { rebuildOntology, updateOntology } from '../../services/api';
import { installBenchmarkSuite, reloadBenchmarkSuiteData, restoreBenchmarkSuite } from '../../services/benchmarks';
import type { BenchmarkSuiteDetail } from '../../types/benchmarks';
import { CATCHES_UP, CardSkeleton, ConnectionNotice, EmptyState, ErrorBanner, ListSkeleton, PageContainer, PageHeader, StatusChip, useBreakpoint, useConfirm, type PageAction } from '../../ui';
import { BENCHMARKS_PATH, NEW_BENCHMARK_PATH } from './BenchmarksPage';

const BACK = { to: BENCHMARKS_PATH, label: 'Benchmarks' };

function Section({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography variant="h6" component="h2" sx={{ mb: subtitle ? 0.5 : 1.5 }}>
        {title}
      </Typography>
      {subtitle && (
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          {subtitle}
        </Typography>
      )}
      {children}
    </Paper>
  );
}

/** The header chip: "Factory", "Modified from factory", or the operation under way. */
function headerChip({ state, progress }: BenchmarkSuiteDetail): { status: string; label: string } {
  if (state === 'factory' || state === 'ready') return { status: 'ready', label: 'Factory' };
  if (state === 'modified') return { status: 'partial', label: 'Modified from factory' };
  return suiteStateChip(state, jobOfState(progress, state)?.kind);
}

/** "3 changes", "1 change". */
function changesText(n: number): string {
  return `${n} ${n === 1 ? 'change' : 'changes'}`;
}

export default function BenchmarkSuitePage() {
  const { key = '' } = useParams<{ key: string }>();
  const { hasPermission } = usePermissions();
  const confirm = useConfirm();
  const { isPhone } = useBreakpoint();
  const { suite, changes, benchmarks, model, ontology, busy, benchmarkLive, polling, failing, lastSuccessAt, ontologyBuilding, followOntology, reload } = useBenchmarkSuite(key);
  const { succeed, fail, feedback } = useSaveFeedback();
  const [actionError, setActionError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [startingRebuild, setStartingRebuild] = useState(false);
  const rebuilding = startingRebuild || ontologyBuilding;
  /** Being deleted from the Ontologies page (#751): nothing on the suite can use it. */
  const ontologyDeleting = ontology !== null && isOntologyDeleting(ontology);
  const [toggling, setToggling] = useState(false);
  const [questionsOpen, setQuestionsOpen] = useState(false);

  const canRun = hasPermission('benchmarks:run');
  const canWriteOntology = hasPermission('ontologies:write');
  const canOperate = canRun && canWriteOntology;

  const detail = suite.data;
  const installed = detail ? isSuiteInstalled(detail) : false;
  const changeCount = changes.data?.changes.length ?? detail?.semantics?.changeCount ?? 0;
  const outOfDate = detail?.ontology?.outOfDate ?? null;

  /** Why Restore and Reload data cannot run now; null when they can. */
  const operationBlocked = busy
    ? 'An operation on this suite is under way.'
    : benchmarkLive
      ? 'A benchmark on this suite is queued or running. Wait for it or cancel it first.'
      : ontologyBuilding
        ? 'The ontology is being built. Wait until the build ends.'
        : ontologyDeleting
          ? 'The ontology is being deleted.'
          : null;

  const run = async (op: () => Promise<unknown>, started: string, failed: string) => {
    setStarting(true);
    setActionError(null);
    try {
      await op();
      succeed(started);
    } catch (err) {
      setActionError(err instanceof Error && err.message ? err.message : failed);
    } finally {
      setStarting(false);
      await reload();
    }
  };

  const retry = detail ? suiteRetry(detail, { run: canRun, writeOntology: canWriteOntology }) : null;
  const install = () => void run(() => installBenchmarkSuite(key), 'Install started', 'Could not start the install');

  const reloadData = async () => {
    const ok = await confirm({
      title: 'Reload data?',
      body: 'Re-creates the suite data exactly as shipped and rebuilds the value index. Your semantic model, ontology and verified examples are not touched.',
      confirmLabel: 'Reload data',
    });
    if (ok) await run(() => reloadBenchmarkSuiteData(key), 'Data reload started', 'Could not start the data reload');
  };

  const restore = async () => {
    const discarded =
      changeCount > 0
        ? `Your ${changesText(changeCount)} from factory are discarded.`
        : 'Nothing differs from factory now: restoring reloads the data and rebuilds the ontology.';
    const ok = await confirm({
      title: 'Restore factory settings?',
      body: (
        <>
          Puts back the semantic model, ontology, value index, verified examples and data exactly as shipped. {discarded} Past benchmark results
          are kept, with the semantics they ran on. Other ontologies are not touched.
        </>
      ),
      confirmLabel: 'Restore factory settings',
      destructive: true,
    });
    if (ok) await run(() => restoreBenchmarkSuite(key), 'Restore started', 'Could not start the restore');
  };

  const startingRef = useRef(false);
  const rebuild = async () => {
    const id = detail?.ontology?.id;
    // The ref stops a second click before the button is disabled.
    if (!id || startingRef.current) return;
    startingRef.current = true;
    setStartingRebuild(true);
    setActionError(null);
    try {
      followOntology(await rebuildOntology(id));
    } catch (err) {
      fail(new Error(buildStartError(err).message), 'Failed to rebuild the ontology');
      // Someone else's build may be running: show it and follow it.
      await reload();
    } finally {
      startingRef.current = false;
      setStartingRebuild(false);
    }
  };

  // The build ended while this page followed it. An operation on the suite (busy) reports its own end.
  const wasBuilding = useRef(false);
  useEffect(() => {
    const ended = wasBuilding.current && !ontologyBuilding && !busy;
    wasBuilding.current = ontologyBuilding;
    if (!ended || !ontology || isOntologyDeleting(ontology)) return;
    const { build } = ontology;
    if (ontology.status !== 'ready' || build?.status === 'partial') {
      fail(new Error(build ? `${cardTitle(build)}. Open the ontology to see why and try again.` : (ontology.errorMessage ?? '')), 'Failed to rebuild the ontology');
      return;
    }
    const { disabledQueries = 0, uncheckedQueries = 0 } = rebuildReport(build) ?? {};
    const unchecked = uncheckedQueries > 0 ? ` ${uncheckedQueriesText(uncheckedQueries)}` : '';
    if (disabledQueries > 0) fail(new Error(`${buildDoneText(build)}. ${disabledQueriesText(disabledQueries)}${unchecked}`), '');
    else succeed(unchecked ? `${buildDoneText(build)}.${unchecked}` : buildDoneText(build));
  }, [ontology, ontologyBuilding, busy, succeed, fail]);

  const setAvailability = async (enabled: boolean) => {
    const id = detail?.ontology?.id;
    if (!id) return;
    setToggling(true);
    try {
      await updateOntology(id, { dataAgentEnabled: enabled });
      succeed(enabled ? 'Available in the Data Agent' : 'Hidden from the Data Agent');
    } catch (err) {
      fail(err, 'Failed to change availability');
    } finally {
      setToggling(false);
      await reload();
    }
  };

  // ─── Header ────────────────────────────────────────────────────────────────
  const runBlocked = !installed || busy || rebuilding || ontologyDeleting || outOfDate !== null;
  const primary: PageAction = {
    key: 'run',
    label: 'Run benchmark',
    Icon: PlayArrowIcon,
    to: `${NEW_BENCHMARK_PATH}?suite=${encodeURIComponent(key)}`,
    hidden: !canRun || !detail,
    disabled: runBlocked,
  };
  const actions: PageAction[] = [
    {
      key: 'restore',
      label: 'Restore factory settings',
      Icon: RestoreIcon,
      onClick: () => void restore(),
      hidden: !canOperate || !detail || detail.state === 'not_installed' || !detail.ontology,
      disabled: operationBlocked !== null || starting,
    },
  ];

  const title = detail?.title ?? (suite.error ? 'Suite' : 'Loading suite…');
  const chip = detail ? headerChip(detail) : null;

  /** On the card of the operation while one runs, else at the top of the page. */
  const notice = failing ? <ConnectionNotice>This does not stop what runs. {CATCHES_UP}</ConnectionNotice> : null;

  return (
    <PageContainer width="wide">
      <PageHeader title={title} subtitle={detail?.description} back={isPhone ? undefined : BACK} primary={primary} actions={actions}>
        {detail && chip && (
          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', alignItems: 'center', mt: 1 }}>
            <Chip size="small" variant="outlined" label={`Built in · v${detail.version}`} />
            <StatusChip status={chip.status} label={chip.label} />
            {detail.versionMismatch && <Chip size="small" color="warning" label={`Installed v${detail.install?.suiteVersion}: restore to update`} />}
          </Stack>
        )}
        {detail && installed && operationBlocked && canOperate && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Restore factory settings and Reload data are unavailable: {operationBlocked}
          </Typography>
        )}
        {detail && installed && outOfDate && !rebuilding && !ontologyDeleting && canRun && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Rebuild the ontology before you run a benchmark.
          </Typography>
        )}
        {polling && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
            Updating every 5 seconds while work is under way.
          </Typography>
        )}
      </PageHeader>

      <ErrorBanner error={actionError} onClose={() => setActionError(null)} />
      {!busy && notice}
      {detail && suite.error && <ErrorBanner error={suite.error} onRetry={() => void reload()} />}

      {!detail ? (
        suite.error ? (
          <ErrorBanner error={suite.error} onRetry={() => void reload()} />
        ) : (
          <Stack spacing={2}>
            <CardSkeleton />
            <ListSkeleton rows={3} />
          </Stack>
        )
      ) : (
        <Stack spacing={{ xs: 2, sm: 3 }}>
          {busy && <SuiteOperationProgress suite={detail} notice={notice} lastUpdateAt={lastSuccessAt} />}
          {detail.state === 'failed' && (
            <SuiteFailurePanel suite={detail} starting={starting} onRetry={retry ? () => void run(retry.run, retry.started, `Could not start the ${retry.noun}`) : undefined} />
          )}
          {detail.state === 'not_installed' && <SuiteInstallPanel suite={detail} canInstall={canOperate} starting={starting} onInstall={install} />}

          {detail.semantics && (
            <SuiteLayerCards
              suite={detail}
              model={model}
              ontology={ontology}
              canOperate={canOperate}
              canWriteOntology={canWriteOntology}
              canOpenModel={hasPermission('semantic_models:read')}
              canOpenOntology={hasPermission('ontologies:read')}
              operationBlocked={operationBlocked ?? (starting ? 'Starting.' : null)}
              rebuilding={rebuilding}
              togglingAvailability={toggling}
              onReloadData={() => void reloadData()}
              onRebuild={() => void rebuild()}
              onAvailabilityChange={(v) => void setAvailability(v)}
              onViewQuestions={() => setQuestionsOpen(true)}
            />
          )}

          {detail.semantics && installed && (
            <GeneratedSemanticsSection
              suiteKey={key}
              canRun={canRun}
              canWriteOntology={canWriteOntology}
              canOpenOntology={hasPermission('ontologies:read')}
              // The API generates a model from one connection only (409 `GENERATED_SEMANTICS_NOT_SUPPORTED`, #649)
              blocked={detail.sources?.length ? 'this suite reads several connections and is measured with its gold semantics only.' : operationBlocked}
            />
          )}

          {detail.semantics && (
            <Section
              title="Changes from factory"
              subtitle="Benchmarks run on what you see here. Each result records whether it used factory or modified semantics."
            >
              <ErrorBanner error={changes.error} onRetry={() => void reload()} />
              {changes.data ? <SuiteChangesTable changes={changes.data.changes} /> : changes.error ? null : <ListSkeleton rows={2} />}
            </Section>
          )}

          <Section title="Benchmarks on this suite">
            <ErrorBanner error={benchmarks.error} onRetry={() => void reload()} />
            {benchmarks.data === undefined ? (
              benchmarks.error ? null : <ListSkeleton rows={2} />
            ) : benchmarks.data.length === 0 ? (
              <EmptyState
                Icon={InsightsOutlinedIcon}
                title="No benchmark on this suite yet"
                body={installed ? 'Run a benchmark to measure the Data Agent on this suite.' : 'Install the suite first.'}
                action={installed && !runBlocked ? { ...primary, key: 'run-empty' } : undefined}
              />
            ) : (
              <SuiteBenchmarksList items={benchmarks.data} />
            )}
          </Section>

          {!detail.semantics && (
            <Section title="Questions">
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                {detail.layers.questions.count} questions, fixed for suite version {detail.version}.
              </Typography>
              <Button variant="outlined" startIcon={<ListAltOutlinedIcon />} onClick={() => setQuestionsOpen(true)} sx={{ minHeight: { xs: 44, sm: 'auto' } }}>
                View questions
              </Button>
            </Section>
          )}
        </Stack>
      )}

      {detail && <SuiteQuestionsDialog suiteKey={key} suiteTitle={detail.title} open={questionsOpen} onClose={() => setQuestionsOpen(false)} />}
      {feedback}
    </PageContainer>
  );
}
