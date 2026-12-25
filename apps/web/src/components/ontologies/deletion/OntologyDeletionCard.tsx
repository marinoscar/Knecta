import { Button } from '@mui/material';
import { type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';

import type { OntologyDeletion } from '../../../types';
import { StepProgressCard, useBreakpoint } from '../../../ui';
import { DELETION_TEXT, currentDeletionStep, deletionErrorText, deletionStepDetail, deletionStepOf, deletionStepStateText, deletionStepTitle } from './deletionText';

export interface OntologyDeletionCardProps {
  deletion: OntologyDeletion;
  /** `ontologies:delete`: may continue one that stopped. */
  canDelete: boolean;
  /** The request to continue is on its way. */
  continuing: boolean;
  onContinue: () => void;
  /** The page cannot reach Knecta: the notice, and when it last could. */
  notice?: ReactNode;
  lastUpdateAt?: number | null;
}

/** How far the deletion of an ontology is, or why it stopped and how to continue it (#751). */
export function OntologyDeletionCard({ deletion, canDelete, continuing, onContinue, notice, lastUpdateAt }: OntologyDeletionCardProps) {
  const { isPhone } = useBreakpoint();
  const stopped = deletion.status === 'stopped';
  const footer = stopped ? (canDelete ? DELETION_TEXT.stoppedFooter : DELETION_TEXT.askSomeone) : isPhone ? DELETION_TEXT.phoneFooter : DELETION_TEXT.footer;

  return (
    <StepProgressCard
      label="Ontology deletion"
      notice={notice}
      lastUpdateAt={lastUpdateAt}
      title={stopped ? DELETION_TEXT.stoppedTitle : DELETION_TEXT.title}
      status={stopped ? deletionErrorText(deletion.errorCode) : deletionStepOf(deletion)}
      statusDetail={stopped ? null : currentDeletionStep(deletion)}
      tone={stopped ? 'error' : null}
      percent={deletion.percent}
      percentLabel="Progress of the deletion"
      steps={deletion.steps.map((step) => ({
        key: step.key,
        title: deletionStepTitle(step.key),
        state: step.state,
        stateText: deletionStepStateText(step),
        detail: isPhone ? null : deletionStepDetail(step.key),
        percent: (step.state === 'running' || step.state === 'failed') && step.total ? (step.done / step.total) * 100 : null,
      }))}
      stepsLabel="Steps of the deletion"
      footer={footer}
      actions={
        stopped ? (
          <>
            {canDelete && (
              <Button variant="contained" onClick={onContinue} disabled={continuing}>
                {continuing ? 'Continuing…' : 'Continue deleting'}
              </Button>
            )}
            <Button variant="outlined" component={RouterLink} to="/ontologies">
              Back to Ontologies
            </Button>
          </>
        ) : undefined
      }
    />
  );
}
