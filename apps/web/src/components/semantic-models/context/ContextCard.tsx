/**
 * The generation context first on the Overview tab (#1341, mocks 07, 08 and
 * 11): the notes, the files with their state, who changed it last, and the way
 * to edit it. The page only knows that there is a context, so the card reads it.
 */
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Box, Button, Card, CardContent, Link, Skeleton, Typography } from '@mui/material';
import { Add as AddIcon, EditOutlined as EditIcon } from '@mui/icons-material';
import { alpha } from '@mui/material/styles';
import { Link as RouterLink } from 'react-router-dom';
import { contextErrorMessage, getGenerationContext, type GenerationContext } from '../../../services/semanticModelSuggestions';
import { listModelRuns, type RunWithReport } from '../../../services/semanticModelRuns';
import { regenerationOf, type RegenerationReport } from '../../../services/semanticModelRegeneration';
import { DateTime, ErrorBanner, RelativeTime } from '../../../ui';
import { WaitingVersions } from '../regeneration/WaitingVersions';
import { FileRow } from './ContextFiles';
import { UPLOAD_EXTENSIONS, partName } from './contextFileText';
import { draftOfContext } from './contextDraft';
import { GenerationContextDialog, type ContextUpdateOptions } from './GenerationContextDialog';

/** Files shown before "Show all". */
const FIRST_FILES = 6;
/** Height of long notes before "Show all", in lines of the box. */
const NOTE_LINES = 12;
/** Characters of notes that surely need the button; shorter ones are counted by line. */
const LONG_NOTES = 1200;

export interface ContextCardProps {
  modelId: string;
  modelName: string;
  modelVersion: number;
  canWrite: boolean;
  update: ContextUpdateOptions;
  /** What was stored before the save made on this page: its new lines are marked. */
  before: GenerationContext | null;
  onSaved: (ctx: GenerationContext, before: GenerationContext | null) => void;
  onReload: () => Promise<void> | void;
  onMessage: (message: string) => void;
  historyPath: string;
  /** Under the text of a model without a context (#1354). */
  children?: ReactNode;
}

const linesOf = (text: string) => text.split('\n').map((line) => line.trim());

interface RunsOfContext {
  /** A run read the context as it is now. */
  used: boolean;
  /** Of the last update that followed a changed context, when it gave new versions. */
  report: RegenerationReport | null;
}

function runsOfContext(runs: RunWithReport[], contextAt: string | null): RunsOfContext {
  const done = runs.filter((run) => run.status === 'completed');
  const readIt = (run: RunWithReport) => {
    if (!contextAt) return false;
    // The first run stores its context with the model, at its end
    if (!regenerationOf(run)) return Date.parse(run.completedAt ?? run.createdAt) >= Date.parse(contextAt);
    return Date.parse(run.createdAt) >= Date.parse(contextAt);
  };
  const last = done.find((run) => regenerationOf(run)?.scope === 'context_change' || (regenerationOf(run) && readIt(run)));
  const report = last ? regenerationOf(last) : null;
  return { used: done.some(readIt), report: report && report.merge.proposals > 0 ? report : null };
}

function Label({ children, id }: { children: ReactNode; id: string }) {
  return (
    <Typography id={id} variant="overline" component="h3" color="text.secondary" sx={{ display: 'block', lineHeight: 1.6, mb: 0.75 }}>
      {children}
    </Typography>
  );
}

function Notes({ title = 'Your notes', text, before }: { title?: string; text: string; before: string | null }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const lines = text.split('\n');
  const long = text.length > LONG_NOTES || lines.length > NOTE_LINES;
  const known = !before?.trim() ? null : new Set(linesOf(before));
  return (
    <Box>
      <Label id={id}>{title}</Label>
      <Box
        id={`${id}-text`}
        role="group"
        aria-labelledby={id}
        sx={{
          border: 1,
          borderColor: 'primary.main',
          borderRadius: 1,
          bgcolor: 'background.default',
          p: 2,
          fontFamily: 'monospace',
          fontSize: '0.875rem',
          lineHeight: 1.7,
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          ...(long && !open ? { maxHeight: `calc(${NOTE_LINES * 1.7}em + 16px)`, overflow: 'hidden', pb: 0 } : {}),
        }}
      >
        {lines.map((line, i) => {
          const added = known !== null && line.trim() !== '' && !known.has(line.trim());
          return (
            <Box key={i} component={added ? 'ins' : 'div'} sx={{ display: 'block', minHeight: '1.7em', textDecoration: 'none', ...(added && { color: (t) => (t.palette.mode === 'light' ? t.palette.secondary.dark : t.palette.secondary.main) }) }}>
              {line}
            </Box>
          );
        })}
      </Box>
      {long && (
        <Button onClick={() => setOpen(!open)} aria-expanded={open} aria-controls={`${id}-text`} sx={{ minHeight: 44, mt: 0.5 }}>
          {open ? 'Show less' : `Show all notes (${text.length.toLocaleString('en-US')} characters)`}
        </Button>
      )}
    </Box>
  );
}

export function ContextCard({ modelId, modelName, modelVersion, canWrite, update, before, onSaved, onReload, onMessage, historyPath, children }: ContextCardProps) {
  const headingId = useId();
  const filesId = useId();
  const [ctx, setCtx] = useState<GenerationContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Null while it is not known: the card then says nothing about runs. */
  const [runs, setRuns] = useState<RunsOfContext | null>(null);
  const report = runs?.report;
  const [allFiles, setAllFiles] = useState(false);
  const [editor, setEditor] = useState<{ files?: File[] } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const round = useRef(0);

  const load = useCallback(async () => {
    const mine = ++round.current;
    try {
      const read = await getGenerationContext(modelId);
      if (round.current !== mine) return;
      setCtx(read);
      setError(null);
      // Beside the context: without it the versions still wait in the tabs
      const all = await listModelRuns(modelId).catch(() => null);
      if (round.current === mine) setRuns(all && runsOfContext(all, read.updatedAt));
    } catch (err) {
      if (round.current === mine) setError(contextErrorMessage(err));
    }
  }, [modelId]);
  useEffect(() => {
    void load();
    return () => void round.current++;
  }, [load, modelVersion]);

  const draft = ctx && draftOfContext(ctx);
  const notes = draft?.text() ?? '';
  const added = draft?.added() ?? [];
  const files = added.filter((part) => part.kind !== 'text');
  const otherNotes = added.filter((part) => part.kind === 'text');
  const isEmpty = ctx !== null && !notes.trim() && added.length === 0;
  const shownFiles = allFiles ? files : files.slice(0, FIRST_FILES);
  const button = { minHeight: 44, width: { xs: '100%', sm: 'auto' } } as const;
  const justNow = before !== null;

  return (
    <Card
      variant="outlined"
      component="section"
      aria-labelledby={headingId}
      sx={
        isEmpty
          ? { borderStyle: 'dashed', bgcolor: 'transparent' }
          : { borderColor: 'secondary.main', backgroundImage: (t) => `linear-gradient(${alpha(t.palette.primary.main, 0.08)}, ${alpha(t.palette.primary.main, 0.08)})` }
      }
    >
      <CardContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1.5 }}>
          <Typography id={headingId} variant="h6" component="h2">
            Context
          </Typography>
          {canWrite && isEmpty && (
            <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, gap: 1.5, width: { xs: '100%', sm: 'auto' } }}>
              <Button variant="outlined" startIcon={<AddIcon />} onClick={() => fileInput.current?.click()} sx={button}>
                Add files
              </Button>
              <input
                ref={fileInput}
                hidden
                type="file"
                multiple
                accept={UPLOAD_EXTENSIONS.join(',')}
                aria-label="Files to add to the context"
                onChange={(e) => {
                  const picked = [...(e.target.files ?? [])];
                  e.target.value = '';
                  if (picked.length > 0) setEditor({ files: picked });
                }}
              />
              <Button variant="contained" onClick={() => setEditor({})} sx={button}>
                Add context
              </Button>
            </Box>
          )}
          {canWrite && ctx && !isEmpty && (
            <Button variant="contained" startIcon={<EditIcon />} onClick={() => setEditor({})} sx={button}>
              Edit context
            </Button>
          )}
        </Box>

        <ErrorBanner error={error} onRetry={() => void load()} />
        {!ctx && !error && (
          <Box aria-busy="true" aria-label="Loading the context">
            <Skeleton width="60%" />
            <Skeleton variant="rounded" height={96} sx={{ mt: 1 }} />
          </Box>
        )}
        {isEmpty && (
          <>
            <Typography variant="body1">
              <strong>No context yet.</strong> This model was built from the data alone.
              {canWrite ? ' You can add context at any time, and Knecta will update only the parts it changes.' : ''}
            </Typography>
            {children}
          </>
        )}
        {ctx && !isEmpty && (
          <>
            <Typography variant="body1" color="text.secondary">
              What you told Knecta about your business.
              {runs?.used && ' The agent used it to write every description, relationship and metric.'}
              {runs && !runs.used && ' The next run reads it: the model was not updated since the context changed.'}
            </Typography>
            {notes.trim() && <Notes text={notes} before={before ? draftOfContext(before).text() : null} />}
            {otherNotes.map((part) => (
              <Notes key={part.key} title={partName(part)} text={part.text} before={null} />
            ))}
            {files.length > 0 && (
              <Box>
                <Label id={filesId}>Your files</Label>
                <Box component="ul" aria-labelledby={filesId} sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  {shownFiles.map((part) => (
                    <FileRow key={part.key} part={part} />
                  ))}
                </Box>
                {files.length > FIRST_FILES && (
                  <Button onClick={() => setAllFiles(!allFiles)} aria-expanded={allFiles} sx={{ minHeight: 44, mt: 0.5 }}>
                    {allFiles ? 'Show fewer files' : `Show all ${files.length.toLocaleString('en-US')} files`}
                  </Button>
                )}
              </Box>
            )}
          </>
        )}
        {ctx?.updatedAt && !isEmpty && (
          <Typography variant="body2" color="text.secondary">
            {justNow ? 'Edited' : 'Last edited'} by {(ctx.updatedBy ?? ctx.createdBy)?.name || 'a former user'}
            {justNow ? ' ' : ', '}
            {justNow ? <RelativeTime value={ctx.updatedAt} /> : <DateTime value={ctx.updatedAt} format="date" />}
            {' · earlier versions are in '}
            <Link component={RouterLink} to={historyPath} sx={{ display: 'inline-block', px: 0.5, mx: -0.5, py: 1.75, my: -1.75 }}>
              History
            </Link>
          </Typography>
        )}
        {report && <WaitingVersions modelId={modelId} modelVersion={modelVersion} report={report} canWrite={canWrite} onResolved={onMessage} onReload={() => void onReload()} />}
      </CardContent>

      <GenerationContextDialog
        open={editor !== null}
        modelId={modelId}
        modelName={modelName}
        purpose="model"
        startInEdit
        pickedFiles={editor?.files}
        modelVersion={modelVersion}
        canEdit={canWrite}
        update={update}
        onClose={() => setEditor(null)}
        onSaved={onSaved}
        onReload={() => {
          setEditor(null);
          void onReload();
        }}
      />
    </Card>
  );
}
