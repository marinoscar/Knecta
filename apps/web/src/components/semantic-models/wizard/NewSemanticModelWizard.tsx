/**
 * "New semantic model" (#641, #1340): Name → Context → Connections → Tables →
 * Generate. The page renders it for who may generate.
 *
 * What the person enters is a draft on the server (`draftSession.ts`), made
 * when the first step is left.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button, Step, StepLabel, Stepper, Typography } from '@mui/material';
import { UnavailableStep } from './UnavailableStep';
import { ApiError, createSemanticModelRun } from '../../../services/api';
import { DRAFT_NOT_FOUND, SEMANTIC_MODEL_NAME_TAKEN, TOKEN_BUDGET_EXCEEDED, hasErrorCode, hasErrorStatus } from '../../../services/errorCodes';
import { isTemporaryFailure } from '../../../services/http';
import { WIZARD_STEP_KEYS, listModelDrafts, type ModelDraftSummary, type WizardStepKey } from '../../../services/semanticModelDrafts';
import { runInProgressOf } from '../../../services/semanticModelRegeneration';
import { fromRunState, getRun, runReportPathOf, type FromRunState, type RunWithReport } from '../../../services/semanticModelRuns';
import { CardSkeleton, ErrorBanner, PageHeader, useBreakpoint } from '../../../ui';
import type { AiBudget } from '../../../hooks/useAiBudget';
import { useFilesSending } from '../context/contextDraft';
import { RunProgressView } from '../runs/RunProgressView';
import { needsNames } from '../runs/runSources';
import { useConnectionNames } from '../runs/useConnectionNames';
import { ChooseTablesStep } from './ChooseTablesStep';
import { ConnectionsStep } from './ConnectionsStep';
import { ContextStep } from './ContextStep';
import { GenerateStep } from './GenerateStep';
import { NameStep } from './NameStep';
import { ResumeDraftDialog } from './ResumeDraftDialog';
import { openDraft, openedDraft, useSaveState, useUnavailable, type DraftSession } from './draftSession';
import type { AddedConnectionState } from './newConnectionLink';
import { DRAFT_GONE } from './runErrors';
import { useStartDraft } from './useStartDraft';
import { useTablePicker } from './useTablePicker';

export const NEW_MODEL_BACK = { to: '/semantic-models', label: 'Semantic models' };
export const NEW_MODEL_TITLE = 'New semantic model';

const STEPS: Record<WizardStepKey, { label: string; subtitle: string }> = {
  name: { label: 'Name', subtitle: 'Name the model. You can change it later.' },
  context: { label: 'Context', subtitle: 'Optional. Tell the agent what it cannot see in the data.' },
  connections: { label: 'Connections', subtitle: 'Pick where the data is. A model can read several connections.' },
  tables: { label: 'Tables', subtitle: 'Pick the tables and views this model covers.' },
  generate: { label: 'Generate', subtitle: 'Check what the agent will work with, then start.' },
};
const PATH = '/semantic-models/new';

type Shown =
  | { kind: 'run'; id: string; run: RunWithReport | null }
  | { kind: 'form'; key: number; session: DraftSession | null }
  | { kind: 'resume'; drafts: ModelDraftSummary[] }
  | { kind: 'error'; message: string; again: boolean };

/**
 * The address holds the draft (`?draft=<id>`) or the run (`?run=<id>`, #816):
 * a reload, or coming back, shows the same one. The step is in the draft.
 */
export function NewSemanticModelWizard() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const startNew = useStartDraft();
  const runId = params.get('run');
  const draftId = params.get('draft');
  const fromRunId = (location.state as Partial<FromRunState> | null)?.fromRunId;
  const target = runId ? `run:${runId}` : draftId ? `draft:${draftId}` : fromRunId ? `again:${location.key}` : 'new';

  const [shown, setShown] = useState<Shown | null>(() => {
    const session = draftId && !runId ? openedDraft(draftId) : undefined;
    return session ? { kind: 'form', key: 0, session } : null;
  });
  const [reload, setReload] = useState(0);
  /** What the address named when it was last read, or what the wizard itself put there. */
  const known = useRef<string | null>(shown ? target : null);
  /** Forms on screen so far: another draft gets another form. */
  const forms = useRef(0);
  const showForm = (session: DraftSession | null) => setShown({ kind: 'form', key: ++forms.current, session });
  /** The draft made from a run, once per visit: an effect can run twice. */
  const again = useRef<{ target: string; made: Promise<DraftSession | null> } | null>(null);

  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);
  /** Puts what is on screen in the address. */
  const name = (kind: 'run' | 'draft', id: string) => {
    // Made after the person went to another page: that page keeps its address
    if (left.current) return;
    known.current = `${kind}:${id}`;
    setParams(new URLSearchParams({ [kind]: id }), { replace: true });
  };
  const showRun = (id: string) => {
    name('run', id);
    setShown({ kind: 'run', id, run: null });
  };

  useEffect(() => {
    if (target === known.current) return;
    let live = true;
    known.current = null;
    setShown(null);
    const found = (next: () => void) => {
      if (!live) return;
      known.current = target;
      next();
    };
    const failed = (missing: string, otherwise: string) => (err: unknown) => {
      if (!live) return;
      const gone = hasErrorStatus(err, 404);
      setShown({ kind: 'error', message: gone ? missing : err instanceof Error ? err.message : otherwise, again: !(err instanceof ApiError) || isTemporaryFailure(err) });
    };
    if (runId) {
      getRun(runId)
        .then((run) => {
          if (run.status === 'completed' && run.semanticModelId) {
            if (live) navigate(runReportPathOf(run.semanticModelId), { replace: true });
          } else found(() => setShown({ kind: 'run', id: runId, run }));
        })
        .catch(failed('This run does not exist. It may have been deleted.', 'The run could not be loaded'));
    } else if (draftId) {
      openDraft(draftId)
        .then((session) => found(() => showForm(session)))
        .catch(failed(DRAFT_GONE, 'The draft could not be loaded'));
    } else if (fromRunId) {
      if (again.current?.target !== target) again.current = { target, made: startNew({ fromRunId }) };
      again.current.made
        .then((session) => {
          if (!live) return;
          if (!session) return navigate(NEW_MODEL_BACK.to, { replace: true });
          name('draft', session.id);
          showForm(session);
        })
        .catch((err: unknown) => {
          again.current = null;
          failed('This run does not exist. It may have been deleted.', 'The draft could not be made')(err);
        });
    } else {
      listModelDrafts()
        // Not known: the person can go on without the offer
        .catch((): ModelDraftSummary[] => [])
        .then((drafts) => found(() => (drafts.length > 0 ? setShown({ kind: 'resume', drafts }) : showForm(null))));
    }
    return () => {
      live = false;
    };
    // The other names are functions of this render that only set state
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, reload]);

  if (shown?.kind === 'form') {
    return (
      <Wizard
        key={shown.key}
        opened={shown.session}
        onDraft={(id) => name('draft', id)}
        onRun={showRun}
        onStartNew={() => setParams(new URLSearchParams(), { replace: true })}
      />
    );
  }
  if (shown?.kind === 'run') {
    return <StartedRun key={shown.id} runId={shown.id} opened={shown.run} onStartAgain={() => navigate(PATH, { replace: true, state: fromRunState(shown.id) })} />;
  }
  return (
    <>
      <PageHeader title={NEW_MODEL_TITLE} back={NEW_MODEL_BACK} />
      {shown?.kind === 'error' ? (
        <>
          <ErrorBanner error={shown.message} {...(shown.again ? { retryLabel: 'Try again', onRetry: () => setReload((k) => k + 1) } : {})} />
          {!shown.again && (
            <Button variant="contained" onClick={() => setParams(new URLSearchParams(), { replace: true })} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
              Start a new model
            </Button>
          )}
        </>
      ) : (
        <CardSkeleton rows={3} />
      )}
      {shown?.kind === 'resume' && (
        <ResumeDraftDialog drafts={shown.drafts} onContinue={(id) => setParams(new URLSearchParams({ draft: id }), { replace: true })} onStartAgain={() => showForm(null)} />
      )}
    </>
  );
}

/** The title, what the step is about, and the steps. */
function WizardHeader({ step, subtitle }: { step: WizardStepKey; subtitle: string }) {
  const { isPhone } = useBreakpoint();
  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, alignItems: { md: 'flex-end' }, columnGap: 4, mb: { xs: 2, sm: 0 } }}>
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <PageHeader title={NEW_MODEL_TITLE} subtitle={subtitle} back={NEW_MODEL_BACK} />
      </Box>
      <Stepper
        activeStep={WIZARD_STEP_KEYS.indexOf(step)}
        alternativeLabel={isPhone}
        connector={isPhone ? undefined : null}
        aria-label="Steps"
        sx={{ flexShrink: 0, mb: { xs: 0, sm: 3 }, gap: { sm: 1 }, '& .MuiStep-alternativeLabel': { px: 0.25 }, '& .MuiStepLabel-label.MuiStepLabel-alternativeLabel': { typography: 'caption', mt: '6px !important' } }}
      >
        {WIZARD_STEP_KEYS.map((key) => (
          <Step key={key} aria-current={key === step ? 'step' : undefined}>
            <StepLabel>{STEPS[key].label}</StepLabel>
          </Step>
        ))}
      </Stepper>
    </Box>
  );
}

/** The run in place of the form; it goes on without the page. */
function StartedRun({ runId, opened, onStartAgain }: { runId: string; opened: RunWithReport | null; onStartAgain: () => void }) {
  const navigate = useNavigate();
  const [run, setRun] = useState(opened);
  const nameOf = useConnectionNames(run !== null && needsNames(run));
  const across = new Set(run?.selection?.map((t) => t.connectionId)).size > 1;
  return (
    <>
      <WizardHeader step="generate" subtitle={across ? 'The agent is building the model across its connections.' : 'The agent is building the model.'} />
      <RunProgressView
        runId={runId}
        run={opened}
        nameOf={nameOf}
        notifies
        onRun={setRun}
        onEnded={({ outcome, semanticModelId }) => {
          if (outcome === 'completed' && semanticModelId) navigate(runReportPathOf(semanticModelId));
        }}
        onStartAgain={onStartAgain}
        endActions={
          <Button key="back" variant="outlined" onClick={() => navigate(NEW_MODEL_BACK.to)}>
            Back to Semantic models
          </Button>
        }
      />
    </>
  );
}

interface WizardProps {
  /** Null for a new model: its draft is made when the first step is left. */
  opened: DraftSession | null;
  onDraft: (draftId: string) => void;
  onRun: (runId: string) => void;
  onStartNew: () => void;
}

function Wizard({ opened, onDraft, onRun, onStartNew }: WizardProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const startNew = useStartDraft();
  const [session, setSession] = useState(opened);
  const [initial] = useState(() => opened?.fields());
  const [added] = useState(() => (opened && (location.state as Partial<AddedConnectionState> | null)?.addedConnection) || null);

  const picker = useTablePicker({ tables: initial?.selection ?? [], connectionIds: initial?.connectionIds ?? [], added });
  const [step, setStep] = useState<WizardStepKey>(added ? 'connections' : (initial?.step ?? 'name'));
  const [modelName, setModelName] = useState(initial?.name ?? '');
  const [refusedName, setRefusedName] = useState<string | null>(null);
  const [description, setDescription] = useState(initial?.description ?? '');
  /** Also of connections that were taken out again: ticked once more, they have it back. */
  const [queryHistory, setQueryHistory] = useState<Readonly<Record<string, boolean>>>(initial?.queryHistory ?? {});
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => session?.hold(), [session]);

  // An added connection is taken once: a reload of this address does not do it again
  useEffect(() => {
    if (added) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
    // The address the wizard opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The session saves what differs. The context is in the session itself
  const { connectionIds } = picker;
  const { tables: selection } = picker.selection;
  useEffect(() => {
    const chosen = Object.fromEntries(Object.entries(queryHistory).filter(([id]) => connectionIds.includes(id)));
    session?.update({ name: modelName, description, step, connectionIds, selection: [...selection.values()], queryHistory: chosen });
  }, [session, modelName, description, step, connectionIds, selection, queryHistory]);

  // Another step starts at its top, and a screen reader hears which one it is
  const body = useRef<HTMLDivElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    window.scrollTo?.({ top: 0 });
    body.current?.focus({ preventScroll: true });
    // A change of step is saved at once, not when typing rests
    void session?.flush();
  }, [step, session]);

  const goTo = (next: WizardStepKey) => {
    setError(null);
    setStep(next);
  };

  const leaveName = async () => {
    if (session) return goTo('context');
    setError(null);
    const name = modelName.trim();
    try {
      const made = await startNew({ name, description: description.trim(), step: 'context' });
      if (!made) return;
      setModelName(name);
      setDescription(description.trim());
      setSession(made);
      onDraft(made.id);
      goTo('context');
    } catch (err) {
      if (hasErrorCode(err, SEMANTIC_MODEL_NAME_TAKEN)) setRefusedName(name);
      else setError(err);
    }
  };

  const start = async (refused: AiBudget['refused']) => {
    if (!session) return;
    setIsStarting(true);
    setError(null);
    try {
      if (!(await session.flush())) {
        // A draft that is gone says so itself
        if (session.saveState().status !== 'gone') setError(new Error('Your last changes could not be saved, so nothing was started. Try again.'));
        return;
      }
      const run = await createSemanticModelRun({ draftId: session.id });
      session.close();
      onRun(run.id);
    } catch (err) {
      // This name was started already, and only the answer was lost
      const running = runInProgressOf(err);
      if (running) return onRun(running);
      if (hasErrorCode(err, TOKEN_BUDGET_EXCEEDED)) refused((err as { details?: unknown }).details);
      if (hasErrorCode(err, SEMANTIC_MODEL_NAME_TAKEN)) {
        setRefusedName(modelName.trim());
        goTo('name');
      } else setError(err);
    } finally {
      setIsStarting(false);
    }
  };

  const position = WIZARD_STEP_KEYS.indexOf(step);
  const saveState = useSaveState(session);
  const unavailable = useUnavailable(session);
  const waits = unavailable > 0 && (step === 'connections' || step === 'tables' || step === 'generate');
  const gone = saveState.status === 'gone' || hasErrorCode(error, DRAFT_NOT_FOUND);
  return (
    <>
      {session && <WarnBeforeUnload session={session} />}
      <WizardHeader step={step} subtitle={STEPS[step].subtitle} />
      {gone && (
        <Problem text={DRAFT_GONE}>
          <Button color="inherit" size="small" onClick={onStartNew} sx={{ minHeight: 44 }}>
            Start a new model
          </Button>
        </Problem>
      )}
      {saveState.status === 'failed' && (
        <Problem text={`Your last changes are not saved. ${saveState.message}`}>
          <Button color="inherit" size="small" onClick={() => void session?.flush()} sx={{ minHeight: 44 }}>
            Save again
          </Button>
        </Problem>
      )}
      {step === 'name' && error !== null && <ErrorBanner error={error instanceof Error ? error.message : 'The draft could not be made'} />}
      <Box ref={body} role="group" aria-label={`Step ${position + 1} of ${WIZARD_STEP_KEYS.length}: ${STEPS[step].label}`} tabIndex={-1} sx={{ '&:focus': { outline: 'none' } }}>
        {step === 'name' && (
          <NameStep modelName={modelName} onModelName={setModelName} refusedName={refusedName} description={description} onDescription={setDescription} onNext={leaveName} />
        )}
        {step === 'context' && session && <ContextStep picker={picker} session={session} onBack={() => goTo('name')} onNext={() => goTo('connections')} />}
        {session && waits && <UnavailableStep count={unavailable} onLeaveOut={session.leaveOutUnavailable} onBack={() => goTo('context')} />}
        {step === 'connections' && session && !waits && (
          <ConnectionsStep
            picker={picker}
            session={session}
            queryHistory={queryHistory}
            onQueryHistory={(id, on) => setQueryHistory((before) => ({ ...before, [id]: on }))}
            onBack={() => goTo('context')}
            onNext={() => goTo('tables')}
          />
        )}
        {step === 'tables' && session && !waits && (
          <ChooseTablesStep picker={picker} session={session} queryHistory={queryHistory} onBack={() => goTo('connections')} onNext={() => goTo('generate')} />
        )}
        {step === 'generate' && session && !waits && (
          <GenerateStep picker={picker} session={session} modelName={modelName} isStarting={isStarting} error={gone ? null : error} onStart={(refused) => void start(refused)} onBack={() => goTo('tables')} goTo={goTo} />
        )}
      </Box>
      {session && (
        <Typography role="status" variant="body2" color="text.secondary" sx={{ mt: 1.5, minHeight: 20, textAlign: { sm: 'right' } }}>
          {saveState.status === 'saving' ? 'Saving the draft...' : saveState.status === 'saved' ? 'Draft saved. Knecta keeps it for 7 days after your last change.' : ''}
        </Typography>
      )}
    </>
  );
}

function Problem({ text, children }: { text: string; children: ReactNode }) {
  return (
    <Alert severity="error" role="alert" action={children} sx={{ mb: 2, flexWrap: 'wrap', overflowWrap: 'anywhere' }}>
      {text}
    </Alert>
  );
}

/** The browser asks before it closes the page on something the server does not have yet. */
function WarnBeforeUnload({ session }: { session: DraftSession }) {
  const { status } = useSaveState(session);
  const sending = useFilesSending(session.context) > 0;
  const unsaved = sending || status === 'saving' || status === 'failed';
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // Chrome before 119 asks only when this is set
      e.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);
  return null;
}
