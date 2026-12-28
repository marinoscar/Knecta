/**
 * Import of a workbook (#1266, mocks 04 to 08): choose the file, check it,
 * look at every change, import. The check and the import are background jobs
 * held by the page, so closing this window stops nothing.
 */
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Link,
  Radio,
  RadioGroup,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import TableChartIcon from '@mui/icons-material/TableChartOutlined';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, formatDayMonth, RelativeTime, StepProgressCard, useConfirm, useDisplayTimeZone } from '../../ui';
import {
  downloadExcelTemplate,
  startExcelCheck,
  startExcelImport,
  type ExcelImportMode,
  type ExcelJob,
  type ExcelReport,
  type NewModelExcelFields,
} from '../../services/excelWorkbooks';
import { sourceCheckSentence } from '../../services/semanticModelInterchange';
import {
  codeText,
  TEMPLATE_EXAMPLES,
  currentStepTitle,
  errorText,
  isExcelLive,
  jobFailureText,
  n,
  plural,
  progressSteps,
  removedByKind,
  stepOf,
  totals,
} from './excelText';
import { AddedByDomain, ConceptReport, ConnectedWarnings, isAllNew, splitConnected } from './ConceptReport';
import { OutdatedNotice, ProblemList, ReportChanges, ReportFile, ReportTotals, problemsTitle } from './ExcelReport';
import type { ExcelSubject } from './excelSubject';
import type { ExcelJobHandle } from './useExcelJob';

export const MAX_WORKBOOK_BYTES = 10 * 1024 * 1024;

/** What a new model adds: its name, and which connection each source is. */
export interface NewSubjectForm {
  /** The name field, shown with the file. */
  fields: ReactNode;
  /** The source questions, shown when the report has `unmapped` or `severalDatabases`. */
  sources: ReactNode;
  /** The name is given. */
  ready: boolean;
  /** Every source is answered. */
  sourcesReady: boolean;
  /** `carried` is what the check being repeated or imported was asked. */
  request: (carried?: ExcelReport['choices']) => NewModelExcelFields;
  /** A file was chosen: the name may start from it. */
  onFile?: (file: File) => void;
}

export interface ExcelImportDialogProps {
  open: boolean;
  subject: ExcelSubject;
  check: ExcelJobHandle;
  importJob: ExcelJobHandle;
  /** Start at the file chooser, not at the latest check. */
  fresh: boolean;
  /** The version the page shows. */
  currentVersion?: number;
  newSubject?: NewSubjectForm;
  onClose: () => void;
  /** "YAML or JSON". */
  onYaml?: () => void;
  /** "Export this model first" and "Export the current version". */
  onExport?: () => void;
  /** The result of this check was shown: it needs no reminder on the page. */
  onSeen?: (jobId: string) => void;
}

const errorsOf = (job: ExcelJob) => (job.report?.problems ?? []).filter((p) => p.severity === 'error');
/** Answered by the source question, not by a change of the file. */
const isSeveral = (p: { code: string }) => p.code === 'SOURCE_SEVERAL_DATABASES';

export function ExcelImportDialog({ open, subject, check, importJob, fresh, currentVersion, newSubject, onClose, onYaml, onExport, onSeen }: ExcelImportDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const confirm = useConfirm();
  const timeZone = useDisplayTimeZone();
  const [picking, setPicking] = useState(fresh);
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ExcelImportMode>('merge');
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setPicking(fresh);
    setError(null);
    setAccepted(false);
  }, [open, fresh]);

  const job = check.job;
  const imported = importJob.job;
  /** The import of this check, running or failed: a completed one closes the window (the page does). */
  const importing = imported && (isExcelLive(imported) || imported.progress.status === 'failed') && (!job || imported.progress.startedAt >= job.progress.startedAt) ? imported : null;
  const view: 'pick' | 'importing' | 'checking' | 'failed' | 'report' = importing && !picking ? 'importing' : picking || !job || job.progress.status === 'cancelled' ? 'pick' : isExcelLive(job) ? 'checking' : job.progress.status === 'completed' && job.report ? 'report' : 'failed';

  const seenId = open && (view === 'report' || view === 'failed') ? job!.jobId : null;
  useEffect(() => {
    if (seenId) onSeen?.(seenId);
  }, [seenId, onSeen]);

  const choose = (f: File | undefined) => {
    if (!f) return;
    setError(null);
    if (!/\.xlsx$/i.test(f.name)) {
      setFile(null);
      setError('Choose an .xlsx file.');
      return;
    }
    if (f.size > MAX_WORKBOOK_BYTES) {
      setFile(null);
      setError(codeText('workbook_too_large', subject.codeWords));
      return;
    }
    setFile(f);
    newSubject?.onFile?.(f);
  };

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

  const runCheck = (input: { file?: File; checkJobId?: string }) =>
    act(async () => {
      await check.start(() => startExcelCheck(subject.routes, { ...input, ...(subject.isNew ? newSubject?.request(input.checkJobId ? job?.report?.choices : undefined) : { mode }) }));
      setPicking(false);
      setAccepted(false);
    });

  const back = () => {
    setPicking(true);
    setError(null);
    setAccepted(false);
  };

  const report = view === 'report' ? job!.report! : null;
  const sum = totals(report);
  // A new model: sources to say before the file can be checked to the end
  const asks = !!report?.unmapped?.length || !!report?.severalDatabases?.length;
  const problems = report?.problems ?? [];
  const invalid = !!report && (!report.valid || errorsOf(job!).length > 0);
  const nothing = !!report && !invalid && sum.total === 0 && !subject.isNew;
  const warnings = problems.filter((p) => p.severity === 'warning');
  const concepts = subject.concepts;
  // An ontology with no concept yet takes the whole file (mock 04)
  const allNew = !!concepts && !!report && !invalid && !nothing && isAllNew(report);
  // Of an ontology: a concept that has data already is said on its own, with the way to it
  const { connected, notes } = splitConnected(concepts ? report?.changes ?? [] : [], warnings, !!concepts);
  const outdated = report?.outdated ?? null;
  const version = outdated?.currentVersion ?? currentVersion;
  const rowErrors = report ? errorsOf(job!).filter((p) => !(asks && isSeveral(p))) : [];
  const rowErrorsTotal = (report?.problemsTotal ?? problems.length) - warnings.length - (report ? errorsOf(job!).length - rowErrors.length : 0);
  const sourceNote = report?.sources ? sourceCheckSentence(report.sources) : null;

  const runImport = async () => {
    if (!report || !job) return;
    if (sum.removed > 0) {
      const what = removedByKind(report.counts) || plural(sum.removed, 'item');
      const ok = await confirm({
        title: `Remove ${what}?`,
        body: `This import removes ${what} from the ${subject.noun}, because the file leaves them out.`,
        confirmLabel: 'Import and remove',
        destructive: true,
      });
      if (!ok) return;
    }
    await act(() =>
      importJob.start(() => startExcelImport(subject.routes, { checkJobId: job.jobId, ...(outdated ? { acceptOutdated: true } : {}), ...(subject.isNew ? newSubject?.request(report.choices) : {}) })),
    );
  };

  const stop = async (handle: ExcelJobHandle, what: 'check' | 'import') => {
    const ok = await confirm({
      title: what === 'check' ? 'Stop the check?' : 'Stop the import?',
      body: what === 'check' ? 'Nothing was changed. You can check the file again.' : 'Nothing is saved. You can import the file again.',
      confirmLabel: 'Stop',
      cancelLabel: 'Keep going',
      destructive: true,
    });
    if (ok) await act(handle.stop);
  };

  const title = subject.isNew ? 'New semantic model from a file' : `Import into ${subject.name}`;
  const saveStarted = !!importing?.progress.steps.some((s) => s.key === 'save' && s.state !== 'waiting');

  const fileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    choose(f);
  };
  const drop = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setDragging(false);
    choose(e.dataTransfer.files?.[0]);
  };

  return (
    <Dialog open={open} onClose={onClose} fullScreen={fullScreen} maxWidth="md" fullWidth aria-labelledby="excel-import-title">
      <DialogTitle id="excel-import-title" sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {view === 'pick' && (
          <>
            {onYaml && (
              <ToggleButtonGroup exclusive value="excel" onChange={(_e, v) => v === 'yaml' && onYaml()} aria-label="Kind of file" sx={{ alignSelf: 'flex-start', '& .MuiToggleButton-root': { minHeight: 44, px: 2, textTransform: 'none' } }}>
                <ToggleButton value="excel">Excel workbook</ToggleButton>
                <ToggleButton value="yaml">YAML or JSON</ToggleButton>
              </ToggleButtonGroup>
            )}
            {newSubject?.fields}
            <Box
              data-testid="excel-drop-zone"
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={drop}
              sx={{ border: 1, borderStyle: 'dashed', borderColor: dragging ? 'primary.main' : 'divider', bgcolor: dragging ? 'action.hover' : 'transparent', borderRadius: 2, p: 3, textAlign: 'center' }}
            >
              <TableChartIcon color="success" aria-hidden sx={{ fontSize: 36 }} />
              <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{file ? file.name : 'Drop your workbook here'}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
                An .xlsx file of at most 10 MB
              </Typography>
              {/* A real button: a label around a hidden input does not answer Enter or Space */}
              <Button variant="outlined" onClick={() => inputRef.current?.click()} sx={{ minHeight: 44 }}>
                Choose a file
              </Button>
              <input ref={inputRef} hidden type="file" accept=".xlsx" aria-label="Excel workbook file" onChange={fileInput} />
            </Box>
            {!subject.isNew && (
              <Box>
                <Typography id="excel-mode-label" component="h3" variant="subtitle2" sx={{ mb: 1 }}>
                  What to do with what is here already
                </Typography>
                <RadioGroup aria-labelledby="excel-mode-label" value={mode} onChange={(e) => setMode(e.target.value as ExcelImportMode)} sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1.5 }}>
                  {(
                    [
                      ['merge', 'Merge', 'Adds and changes. Removes nothing.'],
                      ['replace', 'Replace', 'Also removes what the file leaves out.'],
                    ] as const
                  ).map(([value, label, help]) => (
                    <Box component="label" key={value} sx={{ display: 'flex', gap: 1, alignItems: 'center', minHeight: 44, p: 1, border: 1, borderColor: mode === value ? 'primary.main' : 'divider', borderRadius: 2, cursor: 'pointer' }}>
                      <Radio value={value} inputProps={{ 'aria-label': label, 'aria-describedby': `excel-mode-${value}` }} />
                      <Box>
                        <Typography sx={{ fontWeight: 600 }}>{label}</Typography>
                        <Typography id={`excel-mode-${value}`} variant="body2" color="text.secondary">
                          {help}
                        </Typography>
                      </Box>
                    </Box>
                  ))}
                </RadioGroup>
              </Box>
            )}
            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2 }}>
              <Typography variant="body2" color="text.secondary">
                No workbook yet?
              </Typography>
              {onExport && !subject.isNew && (
                <Link component="button" type="button" variant="body2" onClick={onExport} sx={{ minHeight: 44 }}>
                  {`Export this ${subject.noun} first`}
                </Link>
              )}
              <Link component="button" type="button" variant="body2" onClick={() => void act(() => downloadExcelTemplate(subject.routes))} sx={{ minHeight: 44 }}>
                Download a blank template
              </Link>
            </Box>
            {subject.concepts && (
              <Typography variant="body2" color="text.secondary">
                {TEMPLATE_EXAMPLES}
              </Typography>
            )}
          </>
        )}

        {view === 'checking' && (
          <StepProgressCard
            label="Check of the workbook"
            notice={check.failing ? <ConnectionNotice>This does not stop the check. {CATCHES_UP}</ConnectionNotice> : undefined}
            lastUpdateAt={check.lastSuccessAt}
            title="Checking your workbook"
            status={stepOf(job!.progress)}
            statusDetail={currentStepTitle(job!.progress, subject.stepWords)}
            statusExtra={file ? ` · ${file.name}` : null}
            percent={job!.progress.percent}
            percentLabel="Progress of the check"
            steps={progressSteps(job!.progress, subject.stepWords)}
            stepsLabel="Steps of the check"
            footer="You can close this window. The check goes on and waits here for you. Nothing is changed yet."
          />
        )}

        {view === 'importing' && (
          <StepProgressCard
            label="Excel import"
            notice={importJob.failing ? <ConnectionNotice>This does not stop the import. {CATCHES_UP}</ConnectionNotice> : undefined}
            lastUpdateAt={importJob.lastSuccessAt}
            title={isExcelLive(importing) ? 'Importing your workbook' : 'The import did not finish'}
            status={isExcelLive(importing) ? stepOf(importing!.progress) : jobFailureText(importing!.progress, subject.codeWords)}
            statusDetail={isExcelLive(importing) ? currentStepTitle(importing!.progress, subject.stepWords) : null}
            tone={isExcelLive(importing) ? null : 'error'}
            percent={isExcelLive(importing) ? importing!.progress.percent : undefined}
            percentLabel="Progress of the import"
            steps={progressSteps(importing!.progress, subject.stepWords)}
            stepsLabel="Steps of the import"
            footer={isExcelLive(importing) ? 'You can close this window. The import goes on and waits here for you.' : undefined}
          />
        )}

        {view === 'failed' && <Alert severity="error">{jobFailureText(job!.progress, subject.codeWords)}</Alert>}

        {report && (
          <>
            <ReportFile
              name={report.file.name}
              line={
                <>
                  {[allNew ? null : report.mode === 'replace' ? 'Replace' : report.mode === 'merge' && !subject.isNew ? 'Merge' : null].filter(Boolean).join('')}
                  {outdated && report.file.version != null ? (
                    <>{` · exported${report.file.exportedAt ? ` ${formatDayMonth(report.file.exportedAt, undefined, { timeZone })}` : ''}, version ${report.file.version}`}</>
                  ) : (
                    job!.progress.finishedAt && (
                      <>
                        {!subject.isNew && !allNew && ' · '}
                        <RelativeTime value={job!.progress.finishedAt} prefix={allNew ? 'Checked' : 'checked'} />
                      </>
                    )
                  )}
                  {report.file.rows != null && ` · ${plural(report.file.rows, 'row')}`}
                </>
              }
              action={
                <Button onClick={back} sx={{ minHeight: 44 }}>
                  Choose another file
                </Button>
              }
            />
            {subject.isNew && newSubject?.fields}
            {asks && report.severalDatabases?.length ? <ProblemList problems={errorsOf(job!).filter(isSeveral)} total={errorsOf(job!).filter(isSeveral).length} label="Sources over several databases" /> : null}
            {asks && newSubject?.sources}
            {(report.databasesChanged ?? []).map(({ from, to, datasets }) => (
              <Alert key={`${from}>${to}`} severity="info">{`${plural(datasets, 'dataset')} will read the database ${to} in place of ${from}.`}</Alert>
            ))}
            {invalid ? (
              rowErrors.length > 0 || !asks ? (
                <>
                  <Alert severity="error">
                    <Typography sx={{ fontWeight: 600 }}>{problemsTitle(rowErrors, rowErrorsTotal)}</Typography>
                    <Typography variant="body2">{`Fix them in Excel, save, and choose the file again. Nothing was changed in Knecta.`}</Typography>
                  </Alert>
                  <ProblemList problems={rowErrors} total={rowErrorsTotal} label="Rows to fix" />
                </>
              ) : null
            ) : nothing ? (
              <Alert severity="info">This workbook changes nothing.</Alert>
            ) : (
              <>
                {outdated && <OutdatedNotice outdated={outdated} noun={subject.noun} accepted={accepted} onAccept={setAccepted} />}
                {allNew ? (
                  <AddedByDomain report={report} />
                ) : concepts ? (
                  <ConceptReport changes={report.changes ?? []} total={report.changesTotal ?? report.changes?.length ?? 0} />
                ) : (
                  <>
                    <ReportTotals totals={sum} />
                    <ReportChanges changes={report.changes ?? []} total={report.changesTotal ?? report.changes?.length ?? 0} />
                  </>
                )}
              </>
            )}
            {sourceNote && sourceNote.severity !== 'success' && !asks && <Alert severity={sourceNote.severity}>{sourceNote.text}</Alert>}
            {concepts && <ConnectedWarnings connected={connected} hrefOf={concepts.href} />}
            {notes.length > 0 && !nothing && <ProblemList problems={notes} total={notes.length} label="Notes" />}
          </>
        )}
        <ErrorBanner error={error} />
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        <Typography variant="body2" color="text.secondary" sx={{ mr: 'auto', px: 1 }}>
          {view === 'pick' && 'Nothing is saved until you have seen the changes.'}
          {report && !nothing && invalid && !asks && 'Import is off until every row is fixed.'}
          {report && !invalid && !nothing && outdated && !accepted && 'Tick the box to import.'}
          {allNew && !(outdated && !accepted) && 'The ontology is created and empty until you import.'}
          {report && !invalid && !nothing && !allNew && !(outdated && !accepted) && (concepts ? 'Saved together, as one version.' : subject.isNew || version == null ? `All ${n(sum.total)} are saved together.` : `All ${n(sum.total)} are saved together, as version ${version + 1}.`)}
          {view === 'importing' && saveStarted && isExcelLive(importing) && 'Saving cannot be stopped.'}
        </Typography>

        {view === 'pick' && (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="contained" disabled={!file || busy || (newSubject && !newSubject.ready)} onClick={() => void runCheck({ file: file! })}>
              Check the file
            </Button>
          </>
        )}
        {view === 'checking' && (
          <>
            <Button color="inherit" variant="outlined" disabled={busy || !job!.progress.canCancel} onClick={() => void stop(check, 'check')}>
              Stop
            </Button>
            <Button onClick={onClose}>Close</Button>
          </>
        )}
        {view === 'importing' && (
          <>
            {isExcelLive(importing) && !saveStarted && (
              <Button color="inherit" variant="outlined" disabled={busy || !importing!.progress.canCancel} onClick={() => void stop(importJob, 'import')}>
                Stop
              </Button>
            )}
            {!isExcelLive(importing) && <Button onClick={back}>Choose another file</Button>}
            <Button onClick={onClose}>Close</Button>
          </>
        )}
        {view === 'failed' && (
          <>
            <Button onClick={onClose}>Close</Button>
            <Button variant="contained" onClick={back}>
              Choose another file
            </Button>
          </>
        )}
        {report && nothing && <Button onClick={onClose}>Close</Button>}
        {report && asks && (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button variant="contained" disabled={busy || !newSubject?.sourcesReady || !newSubject?.ready} onClick={() => void runCheck({ checkJobId: job!.jobId })}>
              Check again
            </Button>
          </>
        )}
        {report && !nothing && !asks && (
          <>
            <Button onClick={onClose}>{allNew ? 'Not now' : 'Cancel'}</Button>
            {outdated && onExport && !invalid && (
              <Button variant="outlined" onClick={onExport}>
                Export the current version
              </Button>
            )}
            {invalid && (
              <Button variant="contained" onClick={back}>
                Choose another file
              </Button>
            )}
            <Button variant="contained" disabled={invalid || busy || (!!outdated && !accepted)} onClick={() => void runImport()}>
              {invalid ? 'Import' : allNew ? 'Import everything' : `Import ${plural(sum.total, 'change')}`}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
