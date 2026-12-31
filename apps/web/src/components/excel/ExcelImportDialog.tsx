/**
 * Import of a workbook (#1266, mocks 04 to 08) or of a YAML or JSON file
 * (OSL.8, and of a semantic model OSL.14): choose the file, check it, look at every change, import. The check and the import are background jobs
 * held by the page, so closing this window stops nothing.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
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
import DocumentIcon from '@mui/icons-material/DescriptionOutlined';
import { CATCHES_UP, ConnectionNotice, ErrorBanner, formatDayMonth, RelativeTime, StepProgressCard, useConfirm, useDisplayTimeZone } from '../../ui';
import {
  downloadExcelTemplate,
  startExcelCheck,
  startExcelImport,
  type DataLinkChoice,
  type ExcelImportMode,
  type ExcelJob,
  type ExcelReport,
  type NewModelExcelFields,
} from '../../services/excelWorkbooks';
import { sourceCheckSentence } from '../../services/semanticModelInterchange';
import {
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
import { affectLabel, ImportImpactNotice } from '../semantic-models/interchange/ImportImpact';
import { ImportSourceStep } from '../semantic-models/interchange/ImportSourceStep';
import { ModelFileNotes, ModelFileProblems, unmappedOfReport } from './ModelFileReport';
import { AddedByDomain, ConceptReport, ConnectedWarnings, isAllNew, splitConnected } from './ConceptReport';
import { OutdatedNotice, ProblemList, ReportChanges, ReportFile, ReportTotals, problemsTitle } from './ExcelReport';
import { DataLinksSection, defaultDataLinks, hasLinkChoice, rememberLinkChoice } from './DataLinks';
import { WORKBOOK_WORDS, type ExcelSubject } from './excelSubject';
import type { ExcelJobHandle } from './useExcelJob';
import { FileDropArea } from '../common/FileDropArea';
import { MAX_IMPORT_BYTES, MAX_WORKBOOK_BYTES, tooLargeText } from '../ontologies/fileRules';

export { MAX_WORKBOOK_BYTES };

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
  /** A file chosen before the window opened: it is checked at once, in Merge. */
  initialFile?: File | null;
  newSubject?: NewSubjectForm;
  onClose: () => void;
  /** "YAML or JSON", from the workbook's window. */
  onYaml?: () => void;
  /** "Excel workbook", from the window of a YAML or JSON file. */
  onExcel?: () => void;
  /** "Export this model first" and "Export the current version". */
  onExport?: () => void;
  /** The result of this check was shown: it needs no reminder on the page. */
  onSeen?: (jobId: string) => void;
}

const errorsOf = (job: ExcelJob) => (job.report?.problems ?? []).filter((p) => p.severity === 'error');
/** Answered by the source question, not by a change of the file. */
const isSeveral = (p: { code: string }) => p.code === 'SOURCE_SEVERAL_DATABASES';
/** Why a job failed; a connection that did not answer is named. */
function failureOf(job: ExcelJob, codeWords?: Record<string, string>): string {
  const silent = job.report?.unavailable?.map((c) => c.connectionName).filter(Boolean) ?? [];
  return job.progress.errorCode === 'source_unavailable' && silent.length > 0
    ? `The connection ${silent.join(', ')} did not answer. Try again when it answers.`
    : jobFailureText(job.progress, codeWords);
}
/** A job that ends this soon shows its result with no progress card. */
const QUICK_MS = 1000;

export function ExcelImportDialog({ open, subject, check, importJob, fresh, currentVersion, initialFile, newSubject, onClose, onYaml, onExcel, onExport, onSeen }: ExcelImportDialogProps) {
  const theme = useTheme();
  const fullScreen = useMediaQuery(theme.breakpoints.down('sm'));
  const confirm = useConfirm();
  const titleId = useId();
  const timeZone = useDisplayTimeZone();
  const [picking, setPicking] = useState(fresh);
  const [file, setFile] = useState<File | null>(null);
  const [mode, setMode] = useState<ExcelImportMode>('merge');
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const words = subject.words ?? WORKBOOK_WORDS;
  /** A semantic model's file: its notes and problems are those of the document. */
  const modelFile = words.kind === 'yaml' && !subject.concepts;
  /** Of an existing model: the source of the model chosen for each source of the file. */
  const [mapped, setMapped] = useState<Record<string, string>>({});
  const [linksFile, setLinksFile] = useState<File | null>(null);
  const [linkChoice, setLinkChoice] = useState<{ jobId: string; choice: DataLinkChoice } | null>(null);
  /** A job was just started here: its card waits a second. */
  const [holding, setHolding] = useState(false);
  const holdTimer = useRef<number>();
  useEffect(() => () => window.clearTimeout(holdTimer.current), []);
  const hold = () => {
    if (!words.quick) return;
    window.clearTimeout(holdTimer.current);
    setHolding(true);
    holdTimer.current = window.setTimeout(() => setHolding(false), QUICK_MS);
  };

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
  const shownView: 'pick' | 'importing' | 'checking' | 'failed' | 'report' = importing && !picking ? 'importing' : picking || !job || job.progress.status === 'cancelled' ? 'pick' : isExcelLive(job) ? 'checking' : job.progress.status === 'completed' && job.report ? 'report' : 'failed';

  // Only live work is held back: a job that has ended is shown at once
  const held = holding && (shownView === 'checking' || (shownView === 'importing' && isExcelLive(importing)));
  const view = !held ? shownView : shownView === 'checking' ? 'pick' : 'report';

  const seenId = open && (view === 'report' || view === 'failed') ? job!.jobId : null;
  useEffect(() => {
    if (seenId) onSeen?.(seenId);
  }, [seenId, onSeen]);

  const choose = (f: File | undefined) => {
    if (!f) return;
    setError(null);
    const problem = words.problem(f, subject.codeWords);
    if (problem) {
      setFile(null);
      setError(problem);
      return;
    }
    setFile(f);
    // Another file: its sources are other ones
    if (view === 'pick') setMapped({});
    newSubject?.onFile?.(f);
  };

  const chooseLinks = (f: File | undefined) => {
    if (!f) return;
    const problem = words.problem(f, subject.codeWords);
    setError(problem);
    setLinksFile(problem ? null : f);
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

  const runCheck = (input: { file?: File; checkJobId?: string; mode?: ExcelImportMode; sourceMap?: Record<string, string> }) =>
    act(async () => {
      // The API counts the two files together
      if (linksFile && input.file && input.file.size + linksFile.size > MAX_IMPORT_BYTES) throw new Error(tooLargeText('The two files together'));
      hold();
      await check.start(() => startExcelCheck(subject.routes, { ...input, ...(linksFile ? { mappingFile: linksFile } : {}), ...(subject.isNew ? newSubject?.request(input.checkJobId ? job?.report?.choices : undefined) : { mode: input.mode ?? mode }) }));
      setPicking(false);
      setAccepted(false);
    });

  const sentFile = useRef<File | null>(null);
  useEffect(() => {
    if (!open || !initialFile || sentFile.current === initialFile) return;
    sentFile.current = initialFile;
    const problem = words.problem(initialFile, subject.codeWords);
    setFile(problem ? null : initialFile);
    setError(problem);
    if (!problem) void runCheck({ file: initialFile });
    // Once for each file handed in
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialFile]);

  const back = () => {
    setPicking(true);
    setError(null);
    setAccepted(false);
  };

  const report = view === 'report' ? job!.report! : null;
  const sum = totals(report);
  // A new model: sources to say before the file can be checked to the end
  const asks = !!subject.isNew && (!!report?.unmapped?.length || !!report?.severalDatabases?.length);
  const problems = report?.problems ?? [];
  const invalid = !!report && (!report.valid || errorsOf(job!).length > 0);
  const links = report?.dataLinks;
  const chosen = links ? (linkChoice && linkChoice.jobId === job!.jobId ? linkChoice.choice : defaultDataLinks(links)) : null;
  // Taking the links of another model changes something even when the rest does not
  const linksAdd = !!links && chosen === 'use_fitting' && defaultDataLinks(links) === 'leave_out' && hasLinkChoice(links);
  const offersLinks = hasLinkChoice(links);
  // A document can change something that is no element, such as the model's own properties
  const nothing = !!report && !invalid && sum.total === 0 && !subject.isNew && !offersLinks && !report.documentChanged;
  const uncounted = !!report?.documentChanged && sum.total === 0;
  // An existing model's file whose sources the model does not have (the new model asks in `newSubject`)
  const unmapped = !subject.isNew && report?.unmapped?.length ? unmappedOfReport(report.unmapped) : null;
  const sourceMap = { ...report?.modelSourceMap, ...mapped };
  const canRemap = !!unmapped && unmapped.sources.length > 0 && unmapped.sources.every((s) => sourceMap[s.name]);
  const unchanged = !!report && !invalid && sum.total === 0 && offersLinks && !linksAdd;
  const losing = report?.losingData ?? [];
  // A document has no sheets and rows to point at
  const changes = words.kind === 'yaml' ? (report?.changes ?? []).map((c) => ({ ...c, sheet: '' })) : report?.changes ?? [];
  const warnings = problems.filter((p) => p.severity === 'warning');
  const concepts = subject.concepts;
  // An ontology with no concept yet takes the whole file (mock 04)
  const allNew = !!concepts && !!report && !invalid && !nothing && isAllNew(report);
  // Of an ontology: a concept that has data already is said on its own, with the way to it
  const { connected, notes } = splitConnected(concepts ? changes : [], warnings, !!concepts);
  const outdated = report?.outdated ?? null;
  const version = outdated?.currentVersion ?? currentVersion;
  const rowErrors = report ? errorsOf(job!).filter((p) => !(asks && isSeveral(p))) : [];
  const rowErrorsTotal = (report?.problemsTotal ?? problems.length) - warnings.length - (report ? errorsOf(job!).length - rowErrors.length : 0);
  const impact = invalid || nothing ? undefined : report?.impact;
  const sourceNote = report?.sources && !modelFile ? sourceCheckSentence(report.sources) : null;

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
    await act(async () => {
      hold();
      const started = await importJob.start(() =>
        startExcelImport(subject.routes, {
          checkJobId: job.jobId,
          ...(outdated ? { acceptOutdated: true } : {}),
          ...(offersLinks ? { dataLinks: chosen! } : {}),
          ...(subject.isNew ? newSubject?.request(report.choices) : {}),
        }),
      );
      if (offersLinks) rememberLinkChoice(started, chosen!);
    });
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

  return (
    <Dialog open={open} onClose={onClose} fullScreen={fullScreen} maxWidth="md" fullWidth aria-labelledby={titleId}>
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent dividers sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {view === 'pick' && (
          <>
            {(words.kind === 'excel' ? onYaml : onExcel) && (
              <ToggleButtonGroup exclusive value={words.kind} onChange={(_e, v) => v && v !== words.kind && (v === 'yaml' ? onYaml : onExcel)?.()} aria-label="Kind of file" sx={{ alignSelf: 'flex-start', '& .MuiToggleButton-root': { minHeight: 44, px: 2, textTransform: 'none' } }}>
                <ToggleButton value="excel">Excel workbook</ToggleButton>
                <ToggleButton value="yaml">YAML or JSON</ToggleButton>
              </ToggleButtonGroup>
            )}
            {newSubject?.fields}
            <FileDropArea
              layout="centered"
              testId="excel-drop-zone"
              icon={
                words.kind === 'excel' ? <TableChartIcon color="success" aria-hidden sx={{ fontSize: 36 }} /> : <DocumentIcon color="primary" aria-hidden sx={{ fontSize: 36 }} />
              }
              title={file ? file.name : words.dropTitle}
              hint={words.dropHint}
              accept={words.accept}
              inputLabel={words.inputLabel}
              onFile={choose}
            />
            {words.linksFile && (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5 }}>
                <Button component="label" variant="outlined" color="inherit" sx={{ minHeight: 44 }}>
                  Add a data links file
                  <input
                    hidden
                    type="file"
                    accept={words.accept}
                    aria-label="Data links file (optional)"
                    onChange={(e) => {
                      const picked = e.target.files?.[0];
                      e.target.value = '';
                      chooseLinks(picked);
                    }}
                  />
                </Button>
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {linksFile ? linksFile.name : 'Optional: the data links exported with the ontology.'}
                </Typography>
                {linksFile && (
                  <Button onClick={() => setLinksFile(null)} sx={{ minHeight: 44 }}>
                    Remove
                  </Button>
                )}
              </Box>
            )}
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
                {(words.templateLink || (onExport && !subject.isNew)) && words.none}
              </Typography>
              {onExport && !subject.isNew && (
                <Link component="button" type="button" variant="body2" onClick={onExport} sx={{ minHeight: 44 }}>
                  {`Export this ${subject.noun} first`}
                </Link>
              )}
              {words.templateLink && (
                <Link component="button" type="button" variant="body2" onClick={() => void act(() => downloadExcelTemplate(subject.routes))} sx={{ minHeight: 44 }}>
                  {words.templateLink}
                </Link>
              )}
            </Box>
            {modelFile && !subject.isNew && (
              <Typography variant="body2" color="text.secondary">
                An element the file changes waits for a review again.
              </Typography>
            )}
            {words.kind === 'excel' && subject.concepts && (
              <Typography variant="body2" color="text.secondary">
                {TEMPLATE_EXAMPLES}
              </Typography>
            )}
          </>
        )}

        {view === 'checking' && (
          <StepProgressCard
            label={`Check of the ${words.noun}`}
            notice={check.failing ? <ConnectionNotice>This does not stop the check. {CATCHES_UP}</ConnectionNotice> : undefined}
            lastUpdateAt={check.lastSuccessAt}
            title={`Checking your ${words.noun}`}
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
            label={words.importLabel}
            notice={importJob.failing ? <ConnectionNotice>This does not stop the import. {CATCHES_UP}</ConnectionNotice> : undefined}
            lastUpdateAt={importJob.lastSuccessAt}
            title={isExcelLive(importing) ? `Importing your ${words.noun}` : 'The import did not finish'}
            status={isExcelLive(importing) ? stepOf(importing!.progress) : failureOf(importing!, subject.codeWords)}
            statusDetail={isExcelLive(importing) ? currentStepTitle(importing!.progress, subject.stepWords) : null}
            tone={isExcelLive(importing) ? null : 'error'}
            percent={isExcelLive(importing) ? importing!.progress.percent : undefined}
            percentLabel="Progress of the import"
            steps={progressSteps(importing!.progress, subject.stepWords)}
            stepsLabel="Steps of the import"
            footer={isExcelLive(importing) ? 'You can close this window. The import goes on and waits here for you.' : undefined}
          />
        )}

        {view === 'failed' && <Alert severity="error">{failureOf(job!, subject.codeWords)}</Alert>}

        {report && (
          <>
            <ReportFile
              document={words.kind === 'yaml'}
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
                  {report.file.rows != null && ` · ${plural(report.file.rows, words.kind !== 'yaml' ? 'row' : subject.concepts ? 'concept' : 'table')}`}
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
            {unmapped && (
              <>
                <ImportSourceStep
                  intro="The file names sources that this model does not have. Choose the connection for each, then check again. The names in the file stay as they are."
                  unmapped={unmapped}
                  sources={subject.model?.sources ?? []}
                  chosen={sourceMap}
                  onChoose={(name, key) => setMapped((before) => ({ ...before, [name]: key }))}
                  disabled={busy}
                />
                {/* After a reload the file is no longer held here */}
                {!file && unmapped.sources.length > 0 && (
                  <FileDropArea layout="row" title="Choose the file again" hint="Knecta needs it to check it again." accept={words.accept} inputLabel={words.inputLabel} onFile={choose} />
                )}
              </>
            )}
            {(report.databasesChanged ?? []).map(({ from, to, datasets }) => (
              <Alert key={`${from}>${to}`} severity="info">{`${plural(datasets, 'table')} will read the database ${to} in place of ${from}.`}</Alert>
            ))}
            {invalid ? (
              rowErrors.length > 0 || !(asks || unmapped) ? (
                <>
                  <Alert severity="error">
                    <Typography sx={{ fontWeight: 600 }}>{problemsTitle(rowErrors, rowErrorsTotal)}</Typography>
                    <Typography variant="body2">{words.fix}</Typography>
                  </Alert>
                  {modelFile ? (
                    <ModelFileProblems problems={rowErrors} total={rowErrorsTotal} report={report} file={file} modelId={subject.model?.id} onNavigate={onClose} />
                  ) : (
                    <ProblemList problems={rowErrors} total={rowErrorsTotal} label={words.kind === 'yaml' ? 'Problems to fix' : 'Rows to fix'} fileLabel={words.kind === 'yaml' ? 'The file' : undefined} />
                  )}
                </>
              ) : null
            ) : nothing ? (
              <Alert severity="info">{`This ${words.noun} changes nothing.`}</Alert>
            ) : (
              <>
                {outdated && <OutdatedNotice outdated={outdated} noun={subject.noun} accepted={accepted} onAccept={setAccepted} />}
                {losing.length > 0 && (
                  <Alert severity="warning" variant="outlined">
                    {`${plural(losing.length, 'concept that is removed has', 'concepts that are removed have')} data here: ${losing.join(', ')}.`}
                  </Alert>
                )}
                {unchanged && !allNew ? null : allNew ? (
                  <AddedByDomain report={report} />
                ) : concepts ? (
                  <ConceptReport changes={changes} total={report.changesTotal ?? changes.length} />
                ) : (
                  <>
                    {uncounted && <Alert severity="info">The file changes the model itself, and none of its tables, fields, relationships, metrics or domains.</Alert>}
                    <ReportTotals totals={sum} />
                    <ReportChanges changes={report.changes ?? []} total={report.changesTotal ?? report.changes?.length ?? 0} />
                    <ImportImpactNotice key={job!.jobId} impact={impact} onNavigate={onClose} />
                  </>
                )}
              </>
            )}
            {links && chosen && !invalid && <DataLinksSection key={job!.jobId} links={links} choice={chosen} onChoice={(choice) => setLinkChoice({ jobId: job!.jobId, choice })} />}
            {sourceNote && sourceNote.severity !== 'success' && !asks && <Alert severity={sourceNote.severity}>{sourceNote.text}</Alert>}
            {concepts && <ConnectedWarnings connected={connected} hrefOf={concepts.href} />}
            {modelFile && !asks && !unmapped && <ModelFileNotes report={report} file={file} model={subject.model} onNavigate={onClose} />}
            {!modelFile && notes.length > 0 && !nothing && <ProblemList problems={notes} total={notes.length} label="Notes" fileLabel={words.kind === 'yaml' ? 'The file' : undefined} />}
          </>
        )}
        <ErrorBanner error={error} />
      </DialogContent>
      <DialogActions sx={{ flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        <Typography variant="body2" color="text.secondary" sx={{ mr: 'auto', px: 1 }}>
          {view === 'pick' && 'Nothing is saved until you have seen the changes.'}
          {report && !nothing && invalid && !asks && !unmapped && `Import is off until every ${words.kind === 'yaml' ? 'problem' : 'row'} is fixed.`}
          {report && !invalid && !nothing && outdated && !accepted && 'Tick the box to import.'}
          {allNew && !(outdated && !accepted) && 'The ontology is created and empty until you import.'}
          {report && !invalid && !nothing && !unchanged && !allNew && !(outdated && !accepted) && (concepts || uncounted ? 'Saved together, as one version.' : subject.isNew || version == null ? `All ${n(sum.total)} are saved together.` : `All ${n(sum.total)} are saved together, as version ${version + 1}.`)}
          {view === 'importing' && saveStarted && isExcelLive(importing) && 'Saving cannot be stopped.'}
        </Typography>

        {view === 'pick' && (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="contained"
              disabled={!file || busy || held || (newSubject && !newSubject.ready)}
              startIcon={held ? <CircularProgress size={16} color="inherit" /> : undefined}
              onClick={() => void runCheck({ file: file! })}
            >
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
        {report && unmapped && (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button onClick={back}>Choose another file</Button>
            <Button variant="contained" disabled={busy || !canRemap || !file} onClick={() => void runCheck({ file: file!, mode: report.mode ?? undefined, sourceMap })}>
              Check again
            </Button>
          </>
        )}
        {report && !nothing && !asks && !unmapped && (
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
            <Button
              variant="contained"
              disabled={invalid || busy || held || unchanged || (!!outdated && !accepted)}
              startIcon={held ? <CircularProgress size={16} color="inherit" /> : undefined}
              onClick={() => void runImport()}
            >
              {invalid ? 'Import' : allNew ? 'Import everything' : affectLabel(impact) ?? (sum.total === 0 && offersLinks ? 'Import the data links' : uncounted ? 'Import' : `Import ${plural(sum.total, 'change')}`)}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
