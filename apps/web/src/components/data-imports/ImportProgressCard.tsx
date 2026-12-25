import { Button } from '@mui/material';
import { type ReactNode } from 'react';

import type { UseDataImportRunResult } from '../../hooks/useDataImportRun';
import { ConnectionNotice, ErrorBanner, StepProgressCard, useBreakpoint, useConfirm } from '../../ui';
import { Elapsed } from '../ontologies/build/OntologyBuildCard';
import { IMPORT_TEXT, importCardText, importSteps } from './importText';

export interface ImportProgressCardProps {
  following: UseDataImportRunResult;
  /** `data_imports:write`: may cancel and try again. */
  canWrite: boolean;
  /** Starts a new run after one that ended short. */
  onTryAgain: () => void;
  /** The import has tables of a run before this one. */
  hasEarlierTables?: boolean;
  /** More buttons once the run has ended. */
  actions?: ReactNode;
}

/** The run that `useDataImportRun` follows: how far it is, or how it ended (#823). Nothing without a run. */
export function ImportProgressCard({ following, canWrite, onTryAgain, hasEarlierTables = false, actions }: ImportProgressCardProps) {
  const confirm = useConfirm();
  const { isPhone } = useBreakpoint();
  const { run, isLive, connectionLost, lastSuccessAt, cancelError, isCancelling, isStarting, cancel } = following;
  if (!run) return null;

  const { progress } = run;
  const text = importCardText(run);
  const canCancel = isLive && canWrite && progress.canCancel;
  const canRetry = !isLive && canWrite && progress.canRetry;
  const noResult = progress.status === 'failed' || progress.status === 'cancelled';
  const footer = [isLive && (isPhone ? IMPORT_TEXT.phoneFooter : IMPORT_TEXT.footer), hasEarlierTables && (isLive || noResult) && IMPORT_TEXT.keepsTables].filter(Boolean).join(' ');

  const handleCancel = async () => {
    const ok = await confirm({
      title: 'Cancel this import?',
      body: `The import stops, and what it has converted so far is not kept. ${hasEarlierTables ? 'The tables of the last import stay as they are. ' : ''}You can run it again later.`,
      confirmLabel: 'Cancel the import',
      cancelLabel: 'Keep importing',
      destructive: true,
    });
    if (ok) await cancel();
  };

  return (
    <>
      <ErrorBanner error={isLive ? cancelError : null} />
      <StepProgressCard
        label="Data import"
        notice={connectionLost ? <ConnectionNotice>{IMPORT_TEXT.connectionLost}</ConnectionNotice> : null}
        lastUpdateAt={lastSuccessAt}
        title={text.title}
        status={text.status}
        statusDetail={text.statusDetail}
        statusExtra={isLive && progress.status !== 'queued' ? <Elapsed since={progress.startedAt} /> : null}
        tone={text.tone}
        percent={isLive ? progress.percent : undefined}
        percentLabel="Progress of the import"
        steps={importSteps(progress, !isPhone)}
        stepsLabel="Steps of the import"
        footer={footer || null}
        actions={
          canCancel || canRetry || (!isLive && actions) ? (
            <>
              {canCancel && (
                <Button variant="outlined" color="inherit" onClick={() => void handleCancel()} disabled={isCancelling}>
                  {isCancelling ? 'Cancelling…' : 'Cancel the import'}
                </Button>
              )}
              {canRetry && (
                <Button variant="contained" onClick={onTryAgain} disabled={isStarting}>
                  {isStarting ? 'Starting…' : 'Try again'}
                </Button>
              )}
              {!isLive && actions}
            </>
          ) : undefined
        }
      />
    </>
  );
}
