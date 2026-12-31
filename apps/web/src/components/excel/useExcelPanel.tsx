/**
 * Excel, or a YAML or JSON file (OSL.8), on a subject's page (#1266): the export card, the import dialog, the
 * reminders of a check or import that goes on, the outcome of an import, and a
 * `?excel=<jobId>` (or `?document=<jobId>`) link from "work in progress". The page places `status`
 * between its header and its content, `dialog` anywhere, and wires
 * `exportExcel` and `openImport` to its actions.
 */
import { useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { Link as RouterLink, useSearchParams } from 'react-router-dom';
import { Alert, Box, Button } from '@mui/material';
import { JobStatusCompact } from '../../ui';
import { downloadExcelFile, getExcelJob, startExcelExport, type ExcelJob } from '../../services/excelWorkbooks';
import { currentStepTitle, errorText, isExcelLive, plural, stepOf, totals } from './excelText';
import { DoneCard } from './DoneCard';
import { ExcelExportCard } from './ExcelExportCard';
import { ExcelImportDialog, type ExcelImportDialogProps } from './ExcelImportDialog';
import { WORKBOOK_WORDS, type ExcelSubject } from './excelSubject';
import { readClosed, useExcelJob, writeClosed, forgetClosed } from './useExcelJob';

export interface ExcelPanelOptions {
  /** False while the subject cannot be shown: nothing is read. */
  enabled: boolean;
  canImport: boolean;
  currentVersion?: number;
  /** An import saved something: the page reads the subject again, or opens the new one. */
  onImported?: (job: ExcelJob) => void;
  /** "YAML or JSON" in the import dialog. */
  onYaml?: () => void;
  /** "Excel workbook" in the dialog of a YAML or JSON file. */
  onExcel?: () => void;
  /** "Export this ... first", for a subject whose export is no background job. */
  onExport?: () => void;
  /** More to say on the card of a completed import. */
  importNote?: (job: ExcelJob) => { text: string; action?: ReactNode } | null;
  /** A completed import is shown, also one read after a reload. */
  onImportSeen?: (job: ExcelJob) => void;
  /** The dialog of a subject that asks for more (a new model): mounted while open. */
  Dialog?: ComponentType<ExcelImportDialogProps>;
}

export interface ExcelPanel {
  exportExcel: () => void;
  openImport: () => void;
  /** Opens the window and checks this file at once. */
  openWithFile: (file: File) => void;
  status: ReactNode;
  dialog: ReactNode;
}

export function useExcelPanel(subject: ExcelSubject, { enabled, canImport, currentVersion, onImported, onYaml, onExcel, onExport, importNote, onImportSeen, Dialog = ExcelImportDialog }: ExcelPanelOptions): ExcelPanel {
  const base = subject.routes.base;
  const words = subject.words ?? WORKBOOK_WORDS;
  const exportJobs = useExcelJob(subject.routes, 'export', enabled && !subject.isNew && words.kind === 'excel');
  const check = useExcelJob(subject.routes, 'check', enabled && canImport);
  const importJobs = useExcelJob(subject.routes, 'import', enabled && canImport);
  const [dialog, setDialog] = useState<{ open: boolean; fresh: boolean; file?: File }>({ open: false, fresh: true });
  const [closed, setClosed] = useState<string[]>(() => readClosed(base));
  const [error, setError] = useState<string | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => setClosed(readClosed(base)), [base]);

  const close = useCallback(
    (jobId: string) => {
      writeClosed(base, jobId);
      setClosed(readClosed(base));
    },
    [base],
  );
  const reopen = useCallback(
    (jobId: string) => {
      forgetClosed(base, jobId);
      setClosed(readClosed(base));
    },
    [base],
  );

  /* ---------------------------------------------------------------- export */

  /** The export started on this page: its workbook downloads by itself, once. */
  const startedHere = useRef<string | null>(null);
  const exportJob = exportJobs.job;

  const download = useCallback((job: ExcelJob) => downloadExcelFile(subject.routes, job.jobId, job.file!.name), [subject.routes]);

  const exportExcel = useCallback(async () => {
    setError(null);
    setDialog((d) => ({ ...d, open: false }));
    try {
      startedHere.current = await exportJobs.start(() => startExcelExport(subject.routes));
    } catch (err) {
      setError(errorText(err, subject.codeWords));
    }
  }, [exportJobs, subject.routes, subject.codeWords]);

  useEffect(() => {
    if (!exportJob || exportJob.jobId !== startedHere.current) return;
    if (exportJob.progress.status !== 'completed' || !exportJob.file) return;
    startedHere.current = null;
    download(exportJob).catch((err: unknown) => setError(errorText(err, subject.codeWords)));
  }, [exportJob, download, subject.codeWords]);

  /* ----------------------------------------- ?excel= or ?document= <jobId> */

  const checkJob = check.job;
  const importJob = importJobs.job;
  /** The check shown was imported, or its import runs. */
  const imported = !!importJob && !!checkJob && importJob.progress.startedAt >= checkJob.progress.startedAt;

  const linked = searchParams.get(words.param);
  const dropLink = () =>
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        next.delete(words.param);
        return next;
      },
      { replace: true },
    );

  /** The job whose link opened the dialog. Its link stays in the address while the dialog shows it, so a reload shows it again. */
  const [opened, setOpened] = useState<{ jobId: string; kind: 'check' | 'import' } | null>(null);
  const showsOpened =
    !!opened &&
    dialog.open &&
    (opened.kind === 'check'
      ? checkJob?.jobId === opened.jobId && checkJob.progress.status !== 'cancelled' && !imported
      : importJob?.jobId === opened.jobId && isExcelLive(importJob));

  // Before the effect of an ended import: the page may leave there, and the link must be gone by then
  useEffect(() => {
    if (!opened || showsOpened) return;
    setOpened(null);
    if (linked === opened.jobId) dropLink();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, showsOpened]);

  useEffect(() => {
    if (!linked || !enabled || linked === opened?.jobId) return;
    let cancelled = false;
    (async () => {
      const found = await getExcelJob(subject.routes, linked).catch(() => null);
      if (cancelled) return;
      if (!found || (found.kind !== 'export' && !canImport)) {
        dropLink();
        return;
      }
      reopen(found.jobId);
      const handle = found.kind === 'export' ? exportJobs : found.kind === 'check' ? check : importJobs;
      await handle.show(found.jobId).catch(() => null);
      if (cancelled) return;
      if (found.kind === 'export' || (found.kind === 'import' && found.progress.status === 'completed')) {
        dropLink();
        if (found.kind === 'import' && subject.isNew) onImported?.(found);
      } else {
        setOpened({ jobId: found.jobId, kind: found.kind });
        setDialog({ open: true, fresh: false });
      }
    })();
    return () => {
      cancelled = true;
    };
    // The handles are read at the time of the link: only another link runs this again
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linked, enabled, canImport, base]);

  /* ---------------------------------------------------------------- import */

  /** The imports seen running here: only their end changes the page. */
  const watched = useRef(new Set<string>());

  useEffect(() => {
    if (!importJob) return;
    if (isExcelLive(importJob)) {
      watched.current.add(importJob.jobId);
    } else if (importJob.progress.status === 'completed' && watched.current.delete(importJob.jobId)) {
      setDialog((d) => ({ ...d, open: false }));
      onImported?.(importJob);
    }
  }, [importJob, onImported]);

  const seenImport = importJob?.progress.status === 'completed' ? importJob : null;
  useEffect(() => {
    if (seenImport) onImportSeen?.(seenImport);
  }, [seenImport, onImportSeen]);

  const openImport = useCallback(() => {
    setError(null);
    setDialog({ open: true, fresh: !(isExcelLive(check.job) || isExcelLive(importJobs.job)) });
  }, [check.job, importJobs.job]);
  const openWithFile = useCallback((file: File) => {
    setError(null);
    setDialog({ open: true, fresh: true, file });
  }, []);

  /* ----------------------------------------------------------------- cards */

  const showExport =
    exportJob &&
    !closed.includes(exportJob.jobId) &&
    !(exportJob.progress.status === 'completed' && (!exportJob.file || new Date(exportJob.file.availableUntil).getTime() < Date.now()));

  const importShown = canImport && importJob && !closed.includes(importJob.jobId);
  const checkWaits =
    canImport && checkJob && !dialog.open && !imported && checkJob.progress.status === 'completed' && !closed.includes(checkJob.jobId);

  const reminder = (job: ExcelJob, label: string, line: string, action: string) => (
    <Box sx={{ flex: 'none', mb: 2 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1.5 }}>
        <Box sx={{ flex: 1, minWidth: 200 }}>
          <JobStatusCompact
            status={job.progress.status}
            line={line}
            percent={isExcelLive(job) ? job.progress.percent : undefined}
            percentLabel={`Progress of the ${label}`}
            tone={job.progress.status === 'failed' ? 'error' : undefined}
            fullWidth
          />
        </Box>
        <Button
          variant="outlined"
          sx={{ minHeight: 44 }}
          onClick={() => setDialog({ open: true, fresh: false })}
        >
          {action}
        </Button>
      </Box>
    </Box>
  );

  const report = importJob?.report;
  const importDone = () => {
    if (!importJob) return null;
    const sum = totals(report);
    const version = report?.modelVersion ?? currentVersion;
    const needsReview = report?.needsReview ?? 0;
    const note = importNote?.(importJob);
    return (
      <DoneCard
        label={words.importLabel}
        title={sum.total > 0 ? `Imported ${plural(sum.total, 'change')}` : `The ${words.noun} was imported`}
        second={note?.text}
        line={[
          report?.file.name ? `From ${report.file.name}.` : null,
          version != null ? `The ${subject.noun} is now version ${version}.` : null,
          needsReview > 0 ? `The ${plural(needsReview, 'new item')} ${needsReview === 1 ? 'waits' : 'wait'} for a review.` : null,
        ]
          .filter(Boolean)
          .join(' ')}
        actions={
          <>
            <Button variant="outlined" onClick={() => close(importJob.jobId)}>
              Close
            </Button>
            {note?.action}
            {subject.versionPath && version != null && (
              <Button variant="contained" component={RouterLink} to={subject.versionPath(version)}>
                See the changes
              </Button>
            )}
          </>
        }
      />
    );
  };

  const status = (
    <>
      {error && (
        <Alert severity="error" onClose={() => setError(null)} sx={{ mb: 2, flex: 'none' }}>
          {error}
        </Alert>
      )}
      {showExport && (
        <ExcelExportCard
          subject={subject}
          job={exportJob}
          jobs={exportJobs}
          onClose={() => close(exportJob.jobId)}
          onRetry={() => void exportExcel()}
          onDownload={() => download(exportJob)}
        />
      )}
      {!dialog.open && importShown && isExcelLive(importJob) && reminder(importJob, 'import', `Importing your ${words.noun}. ${stepOf(importJob.progress)}: ${currentStepTitle(importJob.progress, subject.stepWords)}`, 'See progress')}
      {!dialog.open && importShown && importJob.progress.status === 'failed' && reminder(importJob, 'import', 'The import did not finish', 'See the result')}
      {!subject.isNew && importShown && importJob.progress.status === 'completed' && importDone()}
      {!dialog.open && canImport && checkJob && isExcelLive(checkJob) && reminder(checkJob, 'check', `Checking your ${words.noun}. ${stepOf(checkJob.progress)}: ${currentStepTitle(checkJob.progress, subject.stepWords)}`, 'See progress')}
      {checkWaits && reminder(checkJob, 'check', 'Your check is ready', 'See the result')}
    </>
  );

  const dialogNode = canImport && (dialog.open || Dialog === ExcelImportDialog) ? (
    <Dialog
      open={dialog.open}
      fresh={dialog.fresh}
      subject={subject}
      check={check}
      importJob={importJobs}
      currentVersion={currentVersion}
      initialFile={dialog.file}
      onClose={() => setDialog((d) => ({ ...d, open: false }))}
      onYaml={
        onYaml
          ? () => {
              setDialog((d) => ({ ...d, open: false }));
              onYaml();
            }
          : undefined
      }
      onExcel={
        onExcel
          ? () => {
              setDialog((d) => ({ ...d, open: false }));
              onExcel();
            }
          : undefined
      }
      onExport={words.kind === 'excel' ? () => void exportExcel() : onExport}
      onSeen={close}
    />
  ) : null;

  return { exportExcel: () => void exportExcel(), openImport, openWithFile, status, dialog: dialogNode };
}
