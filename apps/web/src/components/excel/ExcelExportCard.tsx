/**
 * An Excel export on its subject's page (#1266, mocks 02 and 03): the step
 * card while it runs, then the workbook to download. Also the outcome of one
 * that failed or was stopped.
 */
import { useState } from 'react';
import { Box, Button } from '@mui/material';
import { CATCHES_UP, ConnectionNotice, DateTime, ErrorBanner, StepProgressCard, useConfirm } from '../../ui';
import type { ExcelJob } from '../../services/excelWorkbooks';
import { elapsedText, currentStepTitle, errorText, formatSize, isExcelLive, jobFailureText, progressSteps, stepOf } from './excelText';
import { DoneCard } from './DoneCard';
import type { ExcelSubject } from './excelSubject';
import type { ExcelJobHandle } from './useExcelJob';

export interface ExcelExportCardProps {
  subject: ExcelSubject;
  job: ExcelJob;
  jobs: Pick<ExcelJobHandle, 'failing' | 'lastSuccessAt' | 'stop'>;
  onClose: () => void;
  onRetry: () => void;
  onDownload: () => Promise<unknown>;
}

const LABEL = 'Excel export';

export function ExcelExportCard({ subject, job, jobs, onClose, onRetry, onDownload }: ExcelExportCardProps) {
  const confirm = useConfirm();
  const words = subject.exportWords;
  const label = words?.label ?? LABEL;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { progress } = job;

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err, subject.codeWords));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    const ok = await confirm({
      title: 'Stop the export?',
      body: words?.stopBody ?? 'No workbook is made. You can export again at any time.',
      confirmLabel: 'Stop',
      cancelLabel: 'Keep going',
      destructive: true,
    });
    if (ok) await act(jobs.stop);
  };

  if (isExcelLive(job)) {
    return (
      <StepProgressCard
        label={label}
        notice={jobs.failing ? <ConnectionNotice>This does not stop the export. {CATCHES_UP}</ConnectionNotice> : undefined}
        lastUpdateAt={jobs.lastSuccessAt}
        title={words?.preparing ?? 'Preparing your Excel workbook'}
        status={stepOf(progress)}
        statusDetail={currentStepTitle(progress, subject.stepWords)}
        statusExtra={` · ${elapsedText(progress)}`}
        percent={progress.percent}
        percentLabel="Progress of the export"
        steps={progressSteps(progress, subject.stepWords)}
        stepsLabel="Steps of the export"
        footer={
          <>
            You can leave this page
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
              {' '}
              or close the browser
            </Box>
            . {words?.waits ?? 'The workbook'} waits here for you for 24 hours.
          </>
        }
        actions={
          <Button variant="outlined" color="inherit" onClick={() => void stop()} disabled={busy || !progress.canCancel}>
            Stop
          </Button>
        }
      >
        <ErrorBanner error={error} />
      </StepProgressCard>
    );
  }

  if (progress.status === 'completed' && job.file) {
    const { name, size, version, availableUntil } = job.file;
    return (
      <DoneCard
        label={label}
        title={words?.ready ?? 'Your workbook is ready'}
        line={[name, formatSize(size), version === null ? null : `version ${version}`].filter(Boolean).join(' · ')}
        second={
          <>
            Kept until <DateTime value={availableUntil} />
          </>
        }
        footer={
          words ? undefined : (
            <>
              Edit the white cells and look at the Check column. Then come back and choose <strong>Import</strong>. You see every change before anything is saved.
            </>
          )
        }
        actions={
          <>
            <Button variant="outlined" onClick={onClose}>
              Close
            </Button>
            <Button variant="contained" onClick={() => void act(onDownload)} disabled={busy}>
              Download
            </Button>
          </>
        }
      >
        {words?.details(job)}
        <ErrorBanner error={error} />
      </DoneCard>
    );
  }

  const stopped = progress.status === 'cancelled';
  return (
    <StepProgressCard
      label={label}
      title={stopped ? 'The export was stopped' : (words?.failed ?? 'The workbook could not be made')}
      status={stopped ? (words?.stopped ?? 'No workbook was made.') : jobFailureText(progress, subject.codeWords)}
      tone={stopped ? 'warning' : 'error'}
      percentLabel="Progress of the export"
      steps={progressSteps(progress, subject.stepWords)}
      stepsLabel="Steps of the export"
      actions={
        <>
          <Button variant="outlined" onClick={onClose}>
            Close
          </Button>
          <Button variant="contained" onClick={onRetry}>
            Try again
          </Button>
        </>
      }
    />
  );
}
