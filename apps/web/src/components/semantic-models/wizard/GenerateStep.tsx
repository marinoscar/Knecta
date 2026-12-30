/** The step "Generate" (mock 05): what the agent will work with, then the start of the run. */
import type { ReactNode } from 'react';
import { Alert, Box, Button, Typography } from '@mui/material';
import { useCanOpenLlmProviders } from '../../../hooks/useCanOpenLlmProviders';
import { usePolling } from '../../../hooks/usePolling';
import { useAiBudget, type AiBudget } from '../../../hooks/useAiBudget';
import type { WizardStepKey } from '../../../services/semanticModelDrafts';
import { CATCHES_UP, ConnectionNotice } from '../../../ui';
import { AiBudgetNotice } from '../../ai-usage/AiBudgetNotice';
import { isUnderWay, useAddedParts, type AddedPart, type ContextDraft } from '../context/contextDraft';
import { notUsedBecause, partName } from '../context/contextFileText';
import { FOLLOW_MS, followReading, isBeingRead } from '../context/contextUploads';
import { areNotesOver, useContextMeasure, type ContextMeter } from '../context/useContextMeasure';
import { ProviderPageLink } from '../runs/ProviderPageLink';
import { Hint, SidePanel, StepButtons, StepPanel } from './WizardStep';
import type { DraftSession } from './draftSession';
import { timeRange, useColumnsPerCall } from './estimate';
import { runErrorMessage } from './runErrors';
import { runSizeOf, useColumnCounts, type RunSize } from './runSize';
import type { TablePicker } from './useTablePicker';

const WHY_NOT = 'wizard-generate-wait';

const n = (v: number) => v.toLocaleString('en-US');
/** Three digits that mean something: 81,934 is 81,900. */
const about = (v: number) => `about ${n(v < 1000 ? v : Number(v.toPrecision(3)))}`;
const counted = (v: number, word: string) => `${n(v)} ${word}${v === 1 ? '' : 's'}`;

/** "Your notes and 3 files"; SQL files have a row of their own. */
function contextText(draft: ContextDraft, parts: readonly AddedPart[]): string {
  const notes = /\S/.test(draft.text()) || parts.some((p) => p.kind === 'text' && /\S/.test(p.text));
  const files = parts.filter((p) => p.kind === 'file' && !notUsedBecause(p)).length;
  if (notes) return files > 0 ? `Your notes and ${counted(files, 'file')}` : 'Your notes';
  return files > 0 ? counted(files, 'file') : 'None';
}

/** The tokens the context adds to the whole run. */
function tokensText({ status, measure }: ContextMeter, size: RunSize): string {
  if (status === 'empty') return 'None';
  if (!measure) return status === 'measuring' ? 'Checking...' : 'Not known';
  const { perRunTokensEstimate: tokens, perRunCalls: calls } = measure;
  // A large context is read in parts (#1339)
  const inParts = measure.mode === 'selected';
  if (tokens === null || calls === null || size.uncounted > 0) return `${about(measure.tokensEstimate)}${inParts ? ', read in parts' : ' in every AI call'}`;
  return `${inParts ? about(tokens).replace('about', 'at most') : about(tokens)} in ${about(calls)} AI ${calls === 1 ? 'call' : 'calls'}`;
}

function timeText({ tables, columns, uncounted }: RunSize, columnsPerCall: number): string {
  if (uncounted === tables) return 'Not known';
  return `${uncounted > 0 ? 'more than ' : ''}${timeRange(columns, columnsPerCall)}`;
}

export interface GenerateStepProps {
  picker: TablePicker;
  session: DraftSession;
  modelName: string;
  isStarting: boolean;
  /** Why the run could not be created. */
  error: unknown;
  /** `refused`: takes over the daily AI budget of a refusal. */
  onStart: (refused: AiBudget['refused']) => void;
  onBack: () => void;
  goTo: (step: WizardStepKey) => void;
}

export function GenerateStep({ picker, session, modelName, isStarting, error, onStart, onBack, goTo }: GenerateStepProps) {
  const { selection, nameOf } = picker;
  const { context } = session;
  useColumnCounts(selection);
  const size = runSizeOf(selection);
  const { columnsPerCall } = useColumnsPerCall();
  const meter = useContextMeasure(context, size.scope);
  const { budget, reached, refused } = useAiBudget();

  const parts = useAddedParts(context);
  const { failing } = usePolling(() => followReading(context, session.files), { active: parts.some(isBeingRead), intervalMs: FOLLOW_MS });
  const underWay = parts.filter(isUnderWay);
  const unused = parts.flatMap((part) => {
    const reason = notUsedBecause(part);
    return reason ? [{ part, reason }] : [];
  });
  const sqlFiles = parts.filter((p) => p.kind === 'sql' && !notUsedBecause(p)).length;

  const canOpenProviders = useCanOpenLlmProviders();
  const problem = error ? runErrorMessage(error, nameOf, canOpenProviders) : null;
  const testing = problem?.testConnectionId ? picker.tests[problem.testConnectionId]?.state : undefined;
  const waits = underWay.length > 0 || meter.over;

  return (
    <>
      <StepPanel
        label="Summary"
        help={
          <SidePanel title="What happens next">
            <Hint>The agent works in the background. You can close the page and come back.</Hint>
            <Hint>When it finishes, the model opens for you to review.</Hint>
          </SidePanel>
        }
      >
        {problem && (
          <Alert severity={testing === 'ok' ? 'info' : 'error'} role="alert" sx={{ overflowWrap: 'anywhere' }}>
            {testing === 'ok' ? 'The connection works. Start the agent again.' : <ProviderPageLink text={problem.message} />}
            {testing === 'failed' && problem.testConnectionId && ` The test failed: ${picker.tests[problem.testConnectionId]?.message ?? 'no reason given'}`}
            {testing !== 'ok' && (
              <Box sx={{ mt: 0.5 }}>
                {problem.testConnectionId && picker.canTest(problem.testConnectionId) && (
                  <Button color="inherit" size="small" disabled={testing === 'testing'} onClick={() => void picker.test(problem.testConnectionId as string)} sx={{ minHeight: 44 }}>
                    {testing === 'testing' ? 'Testing...' : 'Test the connection'}
                  </Button>
                )}
                {problem.fix && <GoTo {...problem.fix} goTo={goTo} />}
              </Box>
            )}
          </Alert>
        )}
        {picker.unusable.length > 0 && (
          <Alert severity="error" role="alert">
            Some tables come from a connection Knecta cannot read.
            <Box sx={{ mt: 0.5 }}>
              <GoTo step="connections" label="Change connections" goTo={goTo} />
            </Box>
          </Alert>
        )}
        <AiBudgetNotice budget={budget} />
        <Box component="dl" sx={{ m: 0, display: 'flex', flexDirection: 'column', gap: 1.5 }}>
          <Row label="Name">{modelName}</Row>
          <Row label="Context">{contextText(context, parts)}</Row>
          <Row label="Connections">{n(selection.connectionIds.length)}</Row>
          <Row label="Tables">{n(selection.tables.size)}</Row>
          {sqlFiles > 0 && <Row label="SQL files">{n(sqlFiles)}</Row>}
          <Row label="Tokens of the context, estimated">{tokensText(meter, size)}</Row>
          <Row label="Time, estimated">{timeText(size, columnsPerCall)}</Row>
        </Box>
        {selection.tables.size === 0 && (
          <Alert severity="info">
            No table is chosen yet.
            <Box sx={{ mt: 0.5 }}>
              <GoTo step="tables" label="Choose tables" goTo={goTo} />
            </Box>
          </Alert>
        )}
        {unused.map(({ part, reason }) => (
          <Alert key={part.key} severity="warning" sx={{ overflowWrap: 'anywhere' }}>
            {partName(part)} will not be used: {reason}.
          </Alert>
        ))}
        {failing && <ConnectionNotice sx={{ mb: 0 }}>The files are still being read. {CATCHES_UP}</ConnectionNotice>}
        {waits && (
          <Alert id={WHY_NOT} severity={meter.over ? 'error' : 'info'} role="status" sx={{ overflowWrap: 'anywhere' }}>
            {meter.over
              ? meter.measure && areNotesOver(meter.measure)
                ? 'The text you wrote is too large for the AI model. Shorten it, or put reference text in a file.'
                : 'The context is too large for the AI model. Shorten it or remove a file.'
              : `${underWay.length === 1 ? `${partName(underWay[0])} is` : `${n(underWay.length)} files are`} still being read. You can start when that is done.`}
            <Box sx={{ mt: 0.5 }}>
              <GoTo step="context" label={meter.over ? 'Change the context' : 'See the files'} goTo={goTo} />
            </Box>
          </Alert>
        )}
      </StepPanel>
      <StepButtons
        onBack={onBack}
        next="Generate"
        busy={isStarting ? 'Starting...' : null}
        disabled={waits || reached || !picker.canContinue || modelName.trim().length === 0}
        describedBy={waits ? WHY_NOT : undefined}
        onNext={() => onStart(refused)}
      />
    </>
  );
}

function GoTo({ step, label, goTo }: { step: WizardStepKey; label: string; goTo: (step: WizardStepKey) => void }) {
  return (
    <Button color="inherit" size="small" onClick={() => goTo(step)} sx={{ minHeight: 44 }}>
      {label}
    </Button>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
      <Typography component="dt" color="text.secondary" sx={{ flexShrink: 0, maxWidth: '50%' }}>
        {label}
      </Typography>
      <Typography component="dd" sx={{ m: 0, minWidth: 0, textAlign: 'right', overflowWrap: 'anywhere' }}>
        {children}
      </Typography>
    </Box>
  );
}
