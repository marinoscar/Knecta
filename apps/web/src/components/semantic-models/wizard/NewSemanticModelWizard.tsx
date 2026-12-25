/** "New semantic model" (#641): Choose tables → Name and context → Generate. The page renders it for who may generate. */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Step, StepLabel, Stepper } from '@mui/material';
import { ApiError, createSemanticModelRun } from '../../../services/api';
import { hasErrorStatus } from '../../../services/errorCodes';
import { isTemporaryFailure } from '../../../services/http';
import { getRun, retryRunState, runReportPathOf, selectionOfRetry, type RetryRun, type RunWithReport } from '../../../services/semanticModelRuns';
import { CardSkeleton, ErrorBanner, PageHeader, useBreakpoint } from '../../../ui';
import { runInProgressOf } from '../../../services/semanticModelRegeneration';
import { createContextDraft, draftOfText } from '../context/contextDraft';
import { ChooseTablesStep } from './ChooseTablesStep';
import { GenerateStep } from './GenerateStep';
import { NameContextStep } from './NameContextStep';
import { useTablePicker } from './useTablePicker';
import { clearWizardDraft, readWizardDraft, writeWizardDraft, type AddedConnectionState } from './wizardDraft';

export const NEW_MODEL_BACK = { to: '/semantic-models', label: 'Semantic models' };
export const NEW_MODEL_TITLE = 'New semantic model';

const STEPS = [
  { label: 'Choose tables', subtitle: 'Pick a source, then its tables. Add tables from more sources at any time.' },
  { label: 'Name and context', subtitle: 'Name the model and give the agent the context it needs. The context is the most important input.' },
  { label: 'Generate', subtitle: 'Review your choices and start the generation.' },
];

/**
 * The address holds the run (`?run=<id>`, #816): a reload, or coming back,
 * shows the same run instead of a form that would start another one.
 */
export function NewSemanticModelWizard() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const runId = params.get('run');
  /** The run in the address that the wizard on screen knows about; undefined while no wizard is on screen. */
  const known = useRef<string | null | undefined>(null);
  const [shown, setShown] = useState<{ key: number; run: RunWithReport | null } | null>(() => (runId ? null : { key: 0, run: null }));
  const [loadError, setLoadError] = useState<{ message: string; again: boolean } | null>(null);
  const [reload, setReload] = useState(0);
  const latest = useRef(navigate);
  latest.current = navigate;

  useEffect(() => {
    if (runId === known.current) return;
    setLoadError(null);
    if (!runId) {
      known.current = null;
      setShown((s) => ({ key: (s?.key ?? 0) + 1, run: null }));
      return;
    }
    let live = true;
    known.current = undefined;
    setShown(null);
    getRun(runId)
      .then((run) => {
        if (!live) return;
        if (run.status === 'completed' && run.semanticModelId) return latest.current(runReportPathOf(run.semanticModelId), { replace: true });
        known.current = runId;
        setShown({ key: 0, run });
      })
      .catch((err) => {
        if (!live) return;
        const message = hasErrorStatus(err, 404) ? 'This run does not exist. It may have been deleted.' : err instanceof Error ? err.message : 'The run could not be loaded';
        setLoadError({ message, again: !(err instanceof ApiError) || isTemporaryFailure(err) });
      });
    return () => {
      live = false;
    };
  }, [runId, reload]);

  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  const onRun = (id: string | null) => {
    // Created after the person went to another page: that page keeps its address
    if (left.current) return;
    known.current = id;
    setParams(new URLSearchParams(id ? { run: id } : ''), { replace: true });
  };

  if (!shown) {
    return (
      <>
        <PageHeader title={NEW_MODEL_TITLE} back={NEW_MODEL_BACK} />
        {!loadError && <CardSkeleton rows={3} />}
        {loadError?.again && <ErrorBanner error={loadError.message} retryLabel="Try again" onRetry={() => setReload((k) => k + 1)} />}
        {loadError && !loadError.again && (
          <>
            <ErrorBanner error={loadError.message} />
            <Button variant="contained" onClick={() => setParams(new URLSearchParams(), { replace: true })} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
              Start a new model
            </Button>
          </>
        )}
      </>
    );
  }
  return <Wizard key={shown.key} openedRun={shown.run} onRun={onRun} />;
}

interface WizardProps {
  /** The run the address named when the page opened. */
  openedRun: RunWithReport | null;
  /** The run on screen changed: null once it is left for a new one. */
  onRun: (runId: string | null) => void;
}

function Wizard({ openedRun, onRun }: WizardProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { isPhone } = useBreakpoint();
  // SMQ.14: a retried run (Runs list, run page) brings its tables, name, description and context
  // #895: else the draft that waited while the person was on another page. A new retry wins over it
  // #816: a run opened by its address brings its own choices, and the draft goes on waiting
  const [{ retry, waiting, retryKey, added }] = useState(() => {
    if (openedRun) return { retry: retryRunState(openedRun).retryRun, waiting: null, retryKey: undefined, added: null };
    const state = location.state as { retryRun?: RetryRun } & Partial<AddedConnectionState> | null;
    const draft = readWizardDraft();
    const fresh = state?.retryRun && draft?.retryKey !== location.key ? state.retryRun : null;
    return { retry: fresh, waiting: fresh ? null : draft, retryKey: fresh ? location.key : draft?.retryKey, added: state?.addedConnection ?? null };
  });
  const [initial] = useState(() => (retry ? selectionOfRetry(retry) : [...(waiting?.selection.values() ?? [])]));

  const picker = useTablePicker({ tables: initial, place: (added ? null : waiting?.place) ?? { screen: 'sources' }, added });
  const [step, setStep] = useState(() => (openedRun ? 2 : added ? 0 : (waiting?.step ?? (initial.length > 0 ? 1 : 0))));
  const [modelName, setModelName] = useState(retry?.name ?? waiting?.name ?? '');
  const [refusedName, setRefusedName] = useState<string | null>(null);
  const [description, setDescription] = useState(retry?.description ?? waiting?.description ?? '');
  // Above the steps, so going on and back changes nothing. The parts of the retried run when it gives them, else its text
  const [draft] = useState(() => waiting?.context ?? (retry?.contextParts?.length ? createContextDraft(retry.contextParts) : draftOfText(retry?.instructions)));
  const [isStarting, setIsStarting] = useState(false);
  const [runId, setRunId] = useState<string | null>(openedRun?.id ?? null);
  const [error, setError] = useState<unknown>(null);

  // A retried run whose connection is gone, or cannot be read, starts at its tables: that is where it is solved
  const unusable = picker.unusable.length > 0;
  const checked = useRef(initial.length === 0);
  useEffect(() => {
    if (checked.current || runId || picker.tree.status !== 'ready') return;
    checked.current = true;
    if (unusable) setStep(0);
  }, [runId, picker.tree.status, unusable]);

  // An added connection is opened once: a reload of this address does not do it again
  useEffect(() => {
    if (added) navigate(location.pathname, { replace: true, state: null });
    // The address the wizard opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Kept while the person is on another page. The text of the context is in `draft` itself
  const { tables: selection } = picker.selection;
  const { place } = picker;
  useEffect(() => {
    if (!runId) writeWizardDraft({ selection, place, step, name: modelName, description, context: draft, retryKey });
  }, [runId, selection, place, step, modelName, description, draft, retryKey]);

  const goTo = (next: number) => {
    setError(null);
    setStep(next);
    window.scrollTo?.({ top: 0 });
  };
  /** Forgets the draft of this wizard, also when the person left while its run was starting; another draft stays. */
  const dropDraft = () => {
    if (readWizardDraft()?.context === draft) clearWizardDraft();
  };
  const showRun = (id: string | null) => {
    if (id) dropDraft();
    setRunId(id);
    onRun(id);
  };
  const start = async () => {
    setIsStarting(true);
    setError(null);
    try {
      const contextParts = draft.parts().map(({ kind, title, text }) => ({ kind, title, text }));
      const run = await createSemanticModelRun({
        name: modelName.trim(),
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(contextParts.length > 0 ? { contextParts } : {}),
        selection: [...picker.selection.tables.values()].map(({ connectionId, database, schema, table }) => ({ connectionId, database, schema, table })),
        ...(picker.dataImportId ? { dataImportId: picker.dataImportId } : {}),
      });
      showRun(run.id);
    } catch (err) {
      // This name was started already, and only the answer was lost
      const live = runInProgressOf(err);
      if (live) return showRun(live);
      setError(err);
      if (err instanceof ApiError && err.code === 'SEMANTIC_MODEL_NAME_TAKEN') setRefusedName(modelName.trim());
    } finally {
      setIsStarting(false);
    }
  };
  const exit = () => {
    dropDraft();
    navigate(NEW_MODEL_BACK.to);
  };

  return (
    <>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, alignItems: { md: 'flex-end' }, columnGap: 4, mb: { xs: 2, sm: 0 } }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <PageHeader title={NEW_MODEL_TITLE} subtitle={runId ? (picker.selection.connectionIds.length > 1 ? 'The agent is building the model across its connections.' : 'The agent is building the model.') : STEPS[step].subtitle} back={NEW_MODEL_BACK} />
        </Box>
        <Stepper activeStep={step} alternativeLabel={isPhone} aria-label="Steps" sx={{ flexShrink: 0, mb: { xs: 0, sm: 3 }, minWidth: { md: 460 } }}>
          {STEPS.map(({ label }) => (
            <Step key={label}>
              <StepLabel>{label}</StepLabel>
            </Step>
          ))}
        </Stepper>
      </Box>

      {step > 0 && !runId && unusable && (
        <Alert severity="error" role="alert" sx={{ mb: 2 }}>
          Some tables come from a connection Knecta cannot read. Go back to the tables and remove them.
        </Alert>
      )}
      {step === 0 && <ChooseTablesStep picker={picker} onNext={() => goTo(1)} onCancel={exit} />}
      {step === 1 && (
        <NameContextStep
          picker={picker}
          modelName={modelName}
          onModelName={setModelName}
          refusedName={refusedName}
          description={description}
          onDescription={setDescription}
          draft={draft}
          onBack={() => goTo(0)}
          onNext={() => goTo(2)}
        />
      )}
      {step === 2 && (
        <GenerateStep
          picker={picker}
          modelName={modelName}
          runId={runId}
          run={openedRun?.id === runId ? openedRun : null}
          isStarting={isStarting}
          error={error}
          onStart={() => void start()}
          onRetry={() => showRun(null)}
          onExit={exit}
          onReady={(modelId) => navigate(runReportPathOf(modelId))}
          onBack={() => goTo(1)}
          onChangeTables={() => goTo(0)}
        />
      )}
    </>
  );
}
