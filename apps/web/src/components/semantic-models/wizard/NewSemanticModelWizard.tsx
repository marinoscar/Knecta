/** "New semantic model" (#641): Choose tables → Name and context → Generate. The page renders it for who may generate. */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Alert, Box, Step, StepLabel, Stepper } from '@mui/material';
import { ApiError, createSemanticModelRun } from '../../../services/api';
import { selectionOfRetry, type RetryRun } from '../../../services/semanticModelRuns';
import { PageHeader, useBreakpoint } from '../../../ui';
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

export function NewSemanticModelWizard() {
  const navigate = useNavigate();
  const location = useLocation();
  const { isPhone } = useBreakpoint();
  // SMQ.14: a retried run (Runs list, run page) brings its tables, name, description and context
  // #895: else the draft that waited while the person was on another page. A new retry wins over it
  const [{ retry, waiting, retryKey, added }] = useState(() => {
    const state = location.state as { retryRun?: RetryRun } & Partial<AddedConnectionState> | null;
    const draft = readWizardDraft();
    const fresh = state?.retryRun && draft?.retryKey !== location.key ? state.retryRun : null;
    return { retry: fresh, waiting: fresh ? null : draft, retryKey: fresh ? location.key : draft?.retryKey, added: state?.addedConnection ?? null };
  });
  const [initial] = useState(() => (retry ? selectionOfRetry(retry) : [...(waiting?.selection.values() ?? [])]));

  const picker = useTablePicker({ tables: initial, place: (added ? null : waiting?.place) ?? { screen: 'sources' }, added });
  const [step, setStep] = useState(() => (added ? 0 : (waiting?.step ?? (initial.length > 0 ? 1 : 0))));
  const [modelName, setModelName] = useState(retry?.name ?? waiting?.name ?? '');
  const [refusedName, setRefusedName] = useState<string | null>(null);
  const [description, setDescription] = useState(retry?.description ?? waiting?.description ?? '');
  // Above the steps, so going on and back changes nothing. The parts of the retried run when it gives them, else its text
  const [draft] = useState(() => waiting?.context ?? (retry?.contextParts?.length ? createContextDraft(retry.contextParts) : draftOfText(retry?.instructions)));
  const [isStarting, setIsStarting] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);

  // A retried run whose connection is gone, or cannot be read, starts at its tables: that is where it is solved
  const unusable = picker.unusable.length > 0;
  const checked = useRef(initial.length === 0);
  useEffect(() => {
    if (checked.current || picker.tree.status !== 'ready') return;
    checked.current = true;
    if (unusable) setStep(0);
  }, [picker.tree.status, unusable]);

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
    if (runId) clearWizardDraft();
    else writeWizardDraft({ selection, place, step, name: modelName, description, context: draft, retryKey });
  }, [runId, selection, place, step, modelName, description, draft, retryKey]);

  const goTo = (next: number) => {
    setError(null);
    setStep(next);
    window.scrollTo?.({ top: 0 });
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
      // Also when the person left while it was starting; another draft stays
      if (readWizardDraft()?.context === draft) clearWizardDraft();
      setRunId(run.id);
    } catch (err) {
      setError(err);
      if (err instanceof ApiError && err.code === 'SEMANTIC_MODEL_NAME_TAKEN') setRefusedName(modelName.trim());
    } finally {
      setIsStarting(false);
    }
  };
  const exit = () => {
    clearWizardDraft();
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
          context={draft.parts}
          runId={runId}
          isStarting={isStarting}
          error={error}
          onStart={() => void start()}
          onRetry={() => setRunId(null)}
          onExit={exit}
          onBack={() => goTo(1)}
          onChangeTables={() => goTo(0)}
        />
      )}
    </>
  );
}
