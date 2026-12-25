/**
 * The run that `useDataImportRun` follows: progress, a lost connection, Cancel
 * and how it ended. The same on the new-import page and on the import's page.
 */
import { Button, Typography } from '@mui/material';
import { StopCircleOutlined as CancelIcon } from '@mui/icons-material';
import type { UseDataImportRunResult } from '../../hooks/useDataImportRun';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, useConfirm } from '../../ui';
import { ImportProgressView } from './ImportProgressView';

export interface ImportRunPanelProps {
  following: UseDataImportRunResult;
  /** `data_imports:write`: may cancel and try again. */
  canWrite: boolean;
  /** Starts a new run after a failure. */
  onTryAgain: () => void;
}

export function ImportRunPanel({ following, canWrite, onTryAgain }: ImportRunPanelProps) {
  const confirm = useConfirm();
  const { run, events, isLive, connectionLost, startError, cancelError, isCancelling, retryStart, cancel } = following;

  const handleCancel = async () => {
    const ok = await confirm({
      title: 'Cancel this import?',
      body: 'The import stops and its tables are not kept. You can run it again later.',
      confirmLabel: 'Cancel import',
      cancelLabel: 'Keep importing',
      destructive: true,
    });
    if (ok) await cancel();
  };

  return (
    <>
      {connectionLost && <ConnectionNotice>This does not stop the import. {CATCHES_UP}</ConnectionNotice>}
      <ErrorBanner error={startError} onRetry={canWrite ? retryStart : undefined} retryLabel="Try again" />
      <ErrorBanner error={isLive ? cancelError : null} />
      <ImportProgressView
        events={events}
        run={run}
        progress={run?.progress ?? null}
        isStreaming={isLive}
        startTime={run ? new Date(run.startedAt ?? run.createdAt).getTime() : null}
        onTryAgain={canWrite ? onTryAgain : undefined}
      />
      {isLive && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
          You can leave this page; the import goes on.
        </Typography>
      )}
      {isLive && canWrite && (
        <Button
          variant="outlined"
          color="error"
          startIcon={<CancelIcon />}
          onClick={() => void handleCancel()}
          disabled={isCancelling}
          sx={{ mt: 2, minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          {isCancelling ? 'Cancelling…' : 'Cancel import'}
        </Button>
      )}
    </>
  );
}
