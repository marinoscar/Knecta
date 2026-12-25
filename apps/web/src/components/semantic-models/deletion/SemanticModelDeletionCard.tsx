import { Button } from '@mui/material';
import { type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { JobProgressView } from '../../../types/jobProgress';
import { StepProgressCard, useBreakpoint } from '../../../ui';
import { deletionStepOf, deletionStepStateText } from '../../ontologies/deletion/deletionText';
import { MODEL_DELETION_TEXT, currentModelDeletionStep, modelDeletionErrorText, modelDeletionStepDetail, modelDeletionStepTitle } from './deletionText';

export interface SemanticModelDeletionCardProps {
  deletion: JobProgressView;
  /** `semantic_models:delete`: may continue one that stopped. */
  canDelete: boolean;
  /** The request to continue is on its way. */
  continuing: boolean;
  onContinue: () => void;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
}

/** How far the deletion of a semantic model is, or why it stopped and how to continue it (#826). */
export function SemanticModelDeletionCard({ deletion, canDelete, continuing, onContinue, notice, lastUpdateAt }: SemanticModelDeletionCardProps) {
  const { isPhone } = useBreakpoint();
  const stopped = deletion.status === 'stopped';
  const canContinue = canDelete && deletion.canRetry;
  const text = MODEL_DELETION_TEXT;
  const footer = stopped ? (canContinue ? text.stoppedFooter : text.askSomeone) : isPhone ? text.phoneFooter : text.footer;

  return (
    <StepProgressCard
      label="Semantic model deletion"
      notice={notice}
      lastUpdateAt={lastUpdateAt}
      title={stopped ? text.stoppedTitle : text.title}
      status={stopped ? modelDeletionErrorText(deletion.errorCode) : deletionStepOf(deletion)}
      statusDetail={stopped ? null : currentModelDeletionStep(deletion)}
      tone={stopped ? 'error' : null}
      percent={deletion.percent}
      percentLabel="Progress of the deletion"
      steps={deletion.steps.map((step) => ({
        key: step.key,
        title: modelDeletionStepTitle(step.key),
        state: step.state,
        stateText: deletionStepStateText(step),
        detail: isPhone ? null : modelDeletionStepDetail(step.key),
        percent: (step.state === 'running' || step.state === 'failed') && step.total ? ((step.done ?? 0) / step.total) * 100 : null,
      }))}
      stepsLabel="Steps of the deletion"
      footer={footer}
      actions={
        stopped ? (
          <>
            {canContinue && (
              <Button variant="contained" onClick={onContinue} disabled={continuing}>
                {continuing ? 'Continuing…' : 'Continue deleting'}
              </Button>
            )}
            <Button variant="outlined" component={RouterLink} to="/semantic-models">
              Back to Semantic models
            </Button>
          </>
        ) : undefined
      }
    />
  );
}
