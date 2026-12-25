// `/admin/settings/benchmarks` (issue #250, docs/specs/BENCHMARKS.md §11.1):
// component checks, answer benchmarks and suites. Reads need `benchmarks:read`
// (the card's gate); Run checks, New benchmark need `benchmarks:run`; Install
// also needs `ontologies:write`. Polls every 5 s while anything is live.
import AddIcon from '@mui/icons-material/Add';
import DownloadOutlinedIcon from '@mui/icons-material/DownloadOutlined';
import InsightsOutlinedIcon from '@mui/icons-material/InsightsOutlined';
import { Paper, Stack, Typography } from '@mui/material';
import { useState, type ReactNode } from 'react';

import { BenchmarksTable } from '../../components/benchmarks/BenchmarksTable';
import { ComponentChecksSection } from '../../components/benchmarks/ComponentChecksSection';
import { PublicPacksPanel } from '../../components/benchmarks/PublicPacksPanel';
import { SuitesSection } from '../../components/benchmarks/SuitesSection';
import { suiteRetry, type SuiteRetry } from '../../components/benchmarks/jobs/retrySuiteJob';
import { OntologySuitesSection } from '../../components/benchmarks/OntologySuitesSection';
import { SettingsPage } from '../../components/settings/SettingsPage';
import { settingsCard } from '../../components/settings/registry';
import { useSaveFeedback } from '../../components/settings/useSaveFeedback';
import { ADMIN_SECTIONS } from '../../config/adminSections';
import { useBenchmarksOverview } from '../../hooks/useBenchmarksOverview';
import { usePermissions } from '../../hooks/usePermissions';
import { installBenchmarkSuite, startBenchmarkChecks } from '../../services/benchmarks';
import { CATCHES_UP, ConnectionNotice, EmptyState, ErrorBanner, ListSkeleton, type PageAction } from '../../ui';
import { ADMIN_BACK } from './AdminSettingsPage';

export const BENCHMARKS_PATH = '/admin/settings/benchmarks';
export const NEW_BENCHMARK_PATH = '/admin/settings/benchmarks/new';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Paper variant="outlined" component="section" aria-label={title} sx={{ p: { xs: 2, sm: 3 }, minWidth: 0 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1.5 }}>
        {title}
      </Typography>
      {children}
    </Paper>
  );
}

export default function BenchmarksPage() {
  const { hasPermission } = usePermissions();
  const canRun = hasPermission('benchmarks:run');
  const canInstall = canRun && hasPermission('ontologies:write');
  const { suites, ontologySuites, benchmarks, checks, checksSuite, live, failing, reload, setChecks } = useBenchmarksOverview();
  const { succeed, fail, feedback } = useSaveFeedback();
  const [installing, setInstalling] = useState<string | null>(null);
  const [startingChecks, setStartingChecks] = useState(false);

  const start = async (key: string, { noun, started, run }: SuiteRetry) => {
    setInstalling(key);
    try {
      await run();
      succeed(started);
      await reload();
    } catch (err) {
      fail(err, `Could not start the ${noun}`);
    } finally {
      setInstalling(null);
    }
  };
  const install = (key: string) => start(key, { noun: 'install', started: 'Install started', run: () => installBenchmarkSuite(key) });

  const runChecks = async () => {
    if (!checksSuite) return;
    setStartingChecks(true);
    try {
      setChecks(await startBenchmarkChecks(checksSuite.key));
      succeed('Component checks started');
    } catch (err) {
      fail(err, 'Could not start the component checks');
    } finally {
      setStartingChecks(false);
    }
  };

  const suitesLoaded = suites.data !== undefined;
  const firstSuite = suites.data?.[0] ?? null;
  const noSuiteInstalled = suitesLoaded && checksSuite === null;
  const installs = firstSuite?.state === 'not_installed' || (firstSuite ? suiteRetry(firstSuite, { run: canRun, writeOntology: canInstall })?.noun === 'install' : false);
  const installFirst: PageAction | undefined =
    firstSuite && canInstall && installs
      ? {
          key: 'install',
          label: `Install ${firstSuite.title}`,
          Icon: DownloadOutlinedIcon,
          onClick: () => void install(firstSuite.key),
          disabled: installing !== null,
        }
      : undefined;
  const newBenchmark: PageAction = { key: 'new', label: 'New benchmark', Icon: AddIcon, to: NEW_BENCHMARK_PATH, hidden: !canRun };

  return (
    <SettingsPage
      card={settingsCard(ADMIN_SECTIONS, BENCHMARKS_PATH)}
      back={ADMIN_BACK}
      width="wide"
      primary={newBenchmark}
      meta={
        <Typography variant="body2" color="text.secondary">
          Answers are graded by running the SQL and comparing rows; no model judges another model.
          {live ? ' Updating every 5 seconds while work is under way.' : ''}
        </Typography>
      }
    >
      {failing && <ConnectionNotice>This does not stop what runs. {CATCHES_UP}</ConnectionNotice>}
      <Stack spacing={{ xs: 2, sm: 3 }}>
        <Section title="Component checks">
          {!suitesLoaded && suites.error ? (
            <ErrorBanner error={suites.error} onRetry={() => void reload()} />
          ) : !suitesLoaded ? (
            <ListSkeleton rows={2} />
          ) : noSuiteInstalled ? (
            <EmptyState
              Icon={InsightsOutlinedIcon}
              title="No suite installed"
              body={
                (suites.data ?? []).some((s) => s.state === 'installing')
                  ? 'The built-in suite is being installed. Checks and benchmarks can run once it is ready.'
                  : 'Install the built-in suite to run component checks and benchmarks.'
              }
              action={installFirst}
            />
          ) : (
            <ComponentChecksSection
              run={checks.data}
              error={checks.error}
              suiteTitle={checksSuite?.title ?? ''}
              canRun={canRun}
              starting={startingChecks}
              onRun={() => void runChecks()}
              onRetry={() => void reload()}
            />
          )}
        </Section>

        <Section title="Answer benchmarks">
          <ErrorBanner error={benchmarks.error} onRetry={() => void reload()} />
          {benchmarks.data === undefined ? (
            benchmarks.error ? null : <ListSkeleton rows={3} />
          ) : benchmarks.data.length === 0 ? (
            <EmptyState
              Icon={InsightsOutlinedIcon}
              title="No benchmark yet"
              body={
                noSuiteInstalled
                  ? 'Install a suite first, then start a benchmark to measure the Data Agent.'
                  : 'Start a benchmark to measure the Data Agent and the ontology behind it.'
              }
              action={noSuiteInstalled ? undefined : { ...newBenchmark }}
            />
          ) : (
            <>
              <BenchmarksTable items={benchmarks.data} suites={[...(suites.data ?? []), ...(ontologySuites.data ?? [])]} />
              {benchmarks.total > benchmarks.data.length && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>
                  Showing the {benchmarks.data.length} newest of {benchmarks.total} benchmarks.
                </Typography>
              )}
            </>
          )}
        </Section>

        <Section title="Suites">
          {suitesLoaded && <ErrorBanner error={suites.error} onRetry={() => void reload()} />}
          {!suitesLoaded ? (
            suites.error ? (
              <ErrorBanner error={suites.error} onRetry={() => void reload()} />
            ) : (
              <ListSkeleton rows={2} />
            )
          ) : (suites.data ?? []).length === 0 ? (
            <EmptyState Icon={InsightsOutlinedIcon} title="No suites" body="This server ships no benchmark suite." />
          ) : (
            <SuitesSection
              suites={suites.data ?? []}
              canRun={canRun}
              canInstall={canInstall}
              installing={installing}
              onInstall={(key) => void install(key)}
              onRetry={(key, retry) => void start(key, retry)}
            />
          )}
          <OntologySuitesSection suites={ontologySuites.data ?? []} />
        </Section>

        <Section title="Public packs">
          <PublicPacksPanel canRun={canRun} canInstall={canInstall} succeed={succeed} fail={fail} onInstalled={() => void reload()} />
        </Section>
      </Stack>
      {feedback}
    </SettingsPage>
  );
}
