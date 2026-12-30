import { useId, useRef, useState, type FormEvent } from 'react';
import { Alert, AlertTitle, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField } from '@mui/material';

import { testUnsavedLlmModel } from '../../services/api';
import type { AdminLlmModel, AdminLlmProvider, CreateLlmModelRequest, LlmModelSteps, LlmModelTestResult, LLMProviderType, LlmStructuredOutputWay, UpdateLlmModelRequest } from '../../types';
import { ErrorBanner, useBreakpoint } from '../../ui';
import { LlmModelFacts, modelFactsForm, modelFactsOf, modelFactsProblems } from './LlmModelFacts';
import { LlmModelStepSettings } from './LlmModelStepSettings';
import { llmErrorText } from './llmErrors';
import { PROVIDER_TYPES } from './llmProviderTypes';
import { LlmProviderTestChecks, modelTestOutcome, StructuredOutputProposal, useShowResult } from './LlmProviderTestChecks';

/** Steps in one order, so that two equal settings compare as equal. */
function stepsKey(steps: LlmModelSteps): string {
  return JSON.stringify(
    Object.entries(steps)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([phase, s]) => [phase, s?.model ?? null, s?.reasoningLevel ?? null, s?.temperature ?? null, s?.lookupModel ?? null]),
  );
}

export interface LlmModelDialogProps {
  provider: AdminLlmProvider;
  /** The model to edit; none to add one. */
  model?: AdminLlmModel | null;
  onClose: () => void;
  onAdd: (data: CreateLlmModelRequest) => Promise<void>;
  onEdit: (data: UpdateLlmModelRequest) => Promise<void>;
  /** Tests the saved model; the result is stored. */
  onTestSaved: () => Promise<LlmModelTestResult>;
  /** Saves another way of structured output for the provider. */
  onUseStructuredOutput: (way: LlmStructuredOutputWay) => Promise<void>;
}

/**
 * Adds a model to a provider, or edits one. A new model, and changed step
 * settings, can be saved only after the three checks passed for exactly what
 * the form says: every change of the model or a step clears the result.
 * Mounted while open, so it always starts from the stored values.
 */
export function LlmModelDialog({ provider, model, onClose, onAdd, onEdit, onTestSaved, onUseStructuredOutput }: LlmModelDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const [modelId, setModelId] = useState(model?.model ?? '');
  const [name, setName] = useState(model?.name ?? '');
  const [description, setDescription] = useState(model?.description ?? '');
  const [steps, setSteps] = useState<LlmModelSteps>(model?.steps ?? {});
  const [facts, setFacts] = useState(() => modelFactsForm(model));
  const [result, setResult] = useState<LlmModelTestResult | null>(null);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const outcomeRef = useShowResult<HTMLDivElement>(result ?? error);
  // An answer to a test of an earlier model or step must not count for this one.
  const testRun = useRef(0);

  const field = PROVIDER_TYPES[provider.type as LLMProviderType]?.modelId ?? { label: 'Model ID', helperText: 'The exact name the provider uses' };
  const stepsChanged = stepsKey(steps) !== stepsKey(model?.steps ?? {});
  const outcome = result ? modelTestOutcome(result) : null;
  const needsPass = !model || stepsChanged;
  const canSave = name.trim() !== '' && modelId.trim() !== '' && (!needsPass || outcome === 'passed') && Object.keys(modelFactsProblems(facts)).length === 0 && busy === null;
  const subject = { provider: provider.name, modelId: modelId.trim(), model: name.trim() || undefined };

  const clearResult = () => {
    testRun.current += 1;
    setResult(null);
    setError(null);
    setBusy((b) => (b === 'test' ? null : b));
  };

  const test = async (before?: () => Promise<void>) => {
    const run = ++testRun.current;
    setBusy('test');
    setResult(null);
    setError(null);
    try {
      await before?.();
      const answer = needsPass
        ? await testUnsavedLlmModel(provider.id, { model: modelId.trim(), ...(Object.keys(steps).length > 0 && { steps }) })
        : await onTestSaved();
      if (run === testRun.current) setResult(answer);
    } catch (err) {
      if (run === testRun.current) setError(llmErrorText(err, subject));
    } finally {
      if (run === testRun.current) setBusy(null);
    }
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    setBusy('save');
    setError(null);
    const { contextWindow, prices } = modelFactsOf(facts);
    const before = modelFactsForm(model);
    const factsChange = {
      ...(facts.contextWindow !== before.contextWindow && { contextWindow }),
      ...((['inputPerMTok', 'outputPerMTok', 'cachedInputPerMTok'] as const).some((key) => facts[key] !== before[key]) && { prices }),
    };
    // The proof of the test: the API stores its result and does not test again.
    const proof = needsPass && result?.testToken ? { testToken: result.testToken } : {};
    try {
      if (model) {
        await onEdit({
          name: name.trim(),
          description: description.trim() || null,
          ...(stepsChanged && { steps: Object.keys(steps).length > 0 ? steps : null }),
          ...factsChange,
          ...proof,
        });
      } else {
        await onAdd({
          model: modelId.trim(),
          name: name.trim(),
          ...(description.trim() && { description: description.trim() }),
          ...(Object.keys(steps).length > 0 && { steps }),
          ...factsChange,
          ...proof,
        });
      }
      onClose();
    } catch (err) {
      setError(llmErrorText(err, subject));
      setBusy(null);
    }
  };

  const close = busy === 'save' ? undefined : onClose;
  return (
    <Dialog open onClose={close} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        {model ? `Edit ${model.name}` : `Add a model to ${provider.name}`}
      </DialogTitle>
      <Box component="form" onSubmit={save} noValidate sx={{ display: 'flex', flexDirection: 'column', minHeight: 0, flexGrow: 1 }}>
        <DialogContent dividers>
          <Stack spacing={2.5}>
            <TextField
              label={field.label}
              required
              fullWidth
              autoFocus={!model}
              value={modelId}
              // The API does not change the name of a stored model: another model is another entry.
              disabled={Boolean(model) || busy === 'save'}
              onChange={(e) => {
                setModelId(e.target.value);
                clearResult();
              }}
              helperText={model ? 'This cannot change. Add another model to use another one.' : field.helperText}
              inputProps={{ maxLength: 200, autoCapitalize: 'none', spellCheck: false }}
            />
            <TextField label="Display name" required fullWidth value={name} disabled={busy === 'save'} onChange={(e) => setName(e.target.value)} inputProps={{ maxLength: 100 }} />
            <TextField
              label="Short description"
              fullWidth
              value={description}
              disabled={busy === 'save'}
              onChange={(e) => setDescription(e.target.value)}
              helperText="People see it when they choose a model"
              inputProps={{ maxLength: 200 }}
            />
            <LlmModelStepSettings
              providerType={provider.type}
              sendsEffort={provider.type !== 'openai_compatible' || provider.config?.sendsReasoningEffort === true}
              models={provider.models.filter((m) => m.id !== model?.id)}
              steps={steps}
              onChange={(next) => {
                setSteps(next);
                clearResult();
              }}
              disabled={busy === 'save'}
            />
            <LlmModelFacts form={facts} onChange={setFacts} disabled={busy === 'save'} />
            {needsPass && model && outcome === null && busy !== 'test' && <Alert severity="info">The steps changed. Test the model again before you save.</Alert>}
            {busy === 'test' && (
              <Alert severity="info" icon={<CircularProgress size={20} />} role="status">
                Testing the model. This can take up to a minute.
              </Alert>
            )}
            {result && outcome && (
              <Alert ref={outcomeRef} severity={outcome === 'passed' ? 'success' : 'error'} role="status" sx={{ '& .MuiAlert-message': { minWidth: 0, flexGrow: 1 } }}>
                <AlertTitle>{outcome === 'passed' ? 'Test passed' : 'Test failed'}</AlertTitle>
                {!result.checks && result.message}
                <LlmProviderTestChecks checks={result.checks} forModel advised={provider.type === 'openai_compatible'} />
                {result.structuredOutputProposal && (
                  <StructuredOutputProposal
                    way={result.structuredOutputProposal}
                    othersAffected={provider.models.some((m) => m.id !== model?.id)}
                    disabled={busy !== null}
                    onUse={() => void test(() => onUseStructuredOutput(result.structuredOutputProposal!))}
                  />
                )}
              </Alert>
            )}
            {error && (
              <Box ref={outcomeRef}>
                <ErrorBanner error={error} />
              </Box>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, '& > :not(style) ~ :not(style)': { ml: 0 } }}>
          <Button onClick={close} disabled={busy === 'save'} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            Cancel
          </Button>
          <Button variant="outlined" onClick={() => void test()} disabled={modelId.trim() === '' || busy !== null} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            {busy === 'test' ? 'Testing…' : 'Test'}
          </Button>
          <Button type="submit" variant="contained" disabled={!canSave} fullWidth={isPhone} sx={{ minHeight: 44 }}>
            {busy === 'save' ? 'Saving…' : model ? 'Save' : 'Add model'}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
