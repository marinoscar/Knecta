/**
 * The generation context of a model (SMS.3, mocks 03 and 04).
 *
 * It opens in read mode: the text with its parts joined, who saved it and who
 * edited it, its length, and Close and Edit. Edit shows the shared editor
 * (#643): one text, files next to it, and the size against the model. There is
 * no length limit.
 *
 * - `purpose="model"` (the model header): Save writes the parts with
 *   `PUT /semantic-models/:id/context` and `If-Match`; a stale version shows
 *   the shared stale message. Files are uploaded while editing and read by the
 *   API (#1337); Save puts them into the context by their ids, and leaving
 *   without saving takes them back.
 * - `purpose="request"` (a suggestion or a regeneration): Edit offers "Use for
 *   this request only" (default) or "Save as the model's context", and a link
 *   back to the saved text. The choice goes to `onApply` as `{ override,
 *   save }`: `override` null means the model's saved context. With `saveNow`
 *   (suggestions) a save is written here first; without it (regeneration) the
 *   caller sends `saveContext` with the run. An override is one text, so files
 *   are joined into it and read in the browser; a regeneration therefore cannot save a context that
 *   has files, now or before, and says so.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  Link,
  Radio,
  RadioGroup,
  Skeleton,
  Typography,
} from '@mui/material';
import { Close as CloseIcon, Edit as EditIcon, Undo as ResetIcon } from '@mui/icons-material';
import { useBreakpoint, useDisplayTimeZone } from '../../../ui';
import {
  contextAuthorLines,
  contextErrorMessage,
  getGenerationContext,
  isPlainContext,
  saveGenerationContext,
  type ContextLimits,
  type GenerationContext,
} from '../../../services/semanticModelSuggestions';
import { modelContextFiles, type ContextFileOwner } from '../../../services/semanticModelContextFiles';
import { isStaleVersion } from '../../../services/semanticModelElements';
import { createContextDraft, draftOfText, joinParts, useAddedParts, useDraftTouched, useFilesUnderWay, type ContextDraft, type DraftSource } from './contextDraft';
import { ContextSizeMeter } from './ContextSizeMeter';
import { discardUploads } from './contextUploads';
import { GenerationContextEditor } from './GenerationContextEditor';
import { useContextMeasure } from './useContextMeasure';

export interface ContextChoice {
  /** The text for this request; null means the model's saved context. */
  override: string | null;
  /** Also save it as the model's context. */
  save: boolean;
}

export interface GenerationContextDialogProps {
  open: boolean;
  modelId: string;
  modelName?: string;
  purpose: 'model' | 'request';
  /** Request purpose: the text already chosen for this request (null: the model's). */
  override?: string | null;
  /** If-Match for a save; default the version the context read returned. */
  modelVersion?: number;
  /** The user may edit (and, for the model, save) the context. */
  canEdit: boolean;
  /** Request purpose: "Save as the model's context" writes it here (suggestions). */
  saveNow?: boolean;
  onClose: () => void;
  onApply?: (choice: ContextChoice) => void;
  /** After a `PUT`: the stored context and the new model version. */
  onSaved?: (ctx: GenerationContext) => void;
  /** Stale version: load the latest model. */
  onReload?: () => void;
}

const characters = (x: number) => `${x.toLocaleString('en-US')} ${x === 1 ? 'character' : 'characters'}`;

export function GenerationContextDialog({
  open,
  modelId,
  modelName,
  purpose,
  override = null,
  modelVersion,
  canEdit,
  saveNow = false,
  onClose,
  onApply,
  onSaved,
  onReload,
}: GenerationContextDialogProps) {
  // The author lines hold a date in the display zone
  useDisplayTimeZone();
  const { isPhone } = useBreakpoint();
  const [ctx, setCtx] = useState<GenerationContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<ContextDraft>(() => createContextDraft());
  /** The parts behind the override applied last, so that its files are still files when it is edited again. */
  const applied = useRef<{ text: string; parts: DraftSource[] } | null>(null);
  const [choice, setChoice] = useState<'request' | 'save'>('request');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setCtx(await getGenerationContext(modelId));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'The context could not be loaded');
    } finally {
      setLoading(false);
    }
  }, [modelId]);

  useEffect(() => {
    if (!open) return;
    setEditing(false);
    setChoice('request');
    setError(null);
    setStale(false);
    setBusy(false);
    void load();
  }, [open, load]);

  const owner = useMemo(() => (purpose === 'model' ? modelContextFiles(modelId) : undefined), [purpose, modelId]);
  /** The draft whose files are part of the context now. */
  const savedWith = useRef<ContextDraft | null>(null);
  // However the editing ends (Cancel, close, another page): files nobody saved are taken back
  useEffect(() => {
    if (!open || !editing || !owner) return undefined;
    return () => {
      if (savedWith.current !== draft) discardUploads(draft, owner);
    };
  }, [open, editing, owner, draft]);
  const filesUnderWay = useFilesUnderWay(draft);
  const unreadable = ctx?.parts?.filter((p) => p.readStatus === 'unreadable').length ?? 0;

  const saved = ctx?.context ?? '';
  const shown = purpose === 'request' && override !== null ? override : saved;
  const savedDraft = () => (ctx?.parts?.length ? createContextDraft(ctx.parts) : draftOfText(saved));

  const startEdit = () => {
    if (purpose === 'request' && override !== null) setDraft(applied.current?.text === override ? createContextDraft(applied.current.parts) : draftOfText(override));
    else setDraft(savedDraft());
    setChoice('request');
    setError(null);
    setStale(false);
    setEditing(true);
  };

  const put = async (): Promise<GenerationContext | null> => {
    try {
      const result = await saveGenerationContext(modelId, draft.writes(), modelVersion ?? ctx?.modelVersion ?? 0);
      savedWith.current = draft;
      setCtx(result);
      onSaved?.(result);
      return result;
    } catch (err) {
      if (isStaleVersion(err)) setStale(true);
      setError(contextErrorMessage(err));
      return null;
    }
  };

  const submit = async () => {
    if (busy) return;
    setError(null);
    setStale(false);
    if (purpose === 'model') {
      setBusy(true);
      const ok = await put();
      setBusy(false);
      if (ok) setEditing(false);
      return;
    }
    // A request: the saved text unchanged means "the model's context"
    if (choice === 'request' || !saveNow) {
      const text = joinParts(draft.parts());
      applied.current = { text, parts: draft.sources() };
      onApply?.(text === saved ? { override: null, save: false } : { override: text, save: choice === 'save' });
      return;
    }
    setBusy(true);
    const ok = await put();
    setBusy(false);
    if (ok) onApply?.({ override: null, save: true });
  };

  const authorLines = ctx ? contextAuthorLines(ctx) : [];
  const subtitle = `${modelName ? `${modelName} · ` : ''}sent with generation runs and suggestions`;
  const confirmLabel =
    purpose === 'model' ? 'Save' : choice === 'save' ? (saveNow ? 'Save and use' : 'Save and use for this run') : 'Use for this request';

  return (
    <Dialog
      open={open}
      // A click beside the dialog must not lose a long text
      onClose={(_e, reason) => {
        if (!busy && !(editing && reason === 'backdropClick')) onClose();
      }}
      fullWidth
      maxWidth={editing ? 'md' : 'sm'}
      fullScreen={isPhone}
      aria-labelledby="generation-context-title"
    >
      <DialogTitle id="generation-context-title" sx={{ pr: 7 }}>
        Generation context
        <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>
          {subtitle}
        </Typography>
        <IconButton aria-label="Close generation context" onClick={onClose} disabled={busy} sx={{ position: 'absolute', right: 8, top: 8, width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, '&&': { pt: 1 } }}>
        {loading && !ctx && (
          <Box aria-label="Loading the context" role="status">
            <Skeleton variant="rounded" height={140} />
          </Box>
        )}
        {loadError && (
          <Alert severity="error" role="alert" action={<Button color="inherit" size="small" onClick={() => void load()}>Retry</Button>}>
            {loadError}
          </Alert>
        )}

        {ctx && !editing && (
          <>
            {purpose === 'request' && override !== null && (
              <Alert severity="info">Changed for this request. The model&apos;s saved context is not changed.</Alert>
            )}
            {shown.trim() ? (
              <Box
                data-testid="context-text"
                sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 2, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '50vh', overflowY: 'auto' }}
              >
                <Typography variant="body2" component="div">
                  {shown}
                </Typography>
              </Box>
            ) : (
              <Typography variant="body2" color="text.secondary">
                {purpose === 'request' && override !== null
                  ? 'No context is used for this request.'
                  : 'No context is saved for this model. A context tells every AI run about your business: definitions, naming rules, what to ignore.'}
              </Typography>
            )}
            {override === null && unreadable > 0 && (
              <Alert severity="warning" role="status">
                {unreadable === 1 ? 'One file of the context cannot be read, so the agent does not use it.' : `${unreadable} files of the context cannot be read, so the agent does not use them.`} {canEdit ? 'Edit shows why.' : ''}
              </Alert>
            )}
            <Box sx={{ display: 'flex', gap: 2, alignItems: 'flex-start', flexWrap: 'wrap' }}>
              <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                {purpose === 'request' && override !== null && saved && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    The model&apos;s saved context:
                  </Typography>
                )}
                {authorLines.map((l) => (
                  <Typography key={l} variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                    {l}
                  </Typography>
                ))}
              </Box>
              <Typography variant="caption" color="text.secondary">
                {characters(shown.length)}
              </Typography>
            </Box>
          </>
        )}

        {ctx && editing && (
          <>
            {error && (
              <Alert
                severity={stale ? 'warning' : 'error'}
                role="alert"
                action={
                  stale && onReload ? (
                    <Button color="inherit" size="small" onClick={onReload}>
                      Reload
                    </Button>
                  ) : undefined
                }
              >
                {error}
              </Alert>
            )}
            <EditContext
              draft={draft}
              owner={owner}
              limits={ctx.limits}
              purpose={purpose}
              choice={choice}
              onChoice={setChoice}
              saveNow={saveNow}
              savedPlain={isPlainContext(ctx)}
              overridden={override !== null}
              onReset={() => setDraft(savedDraft())}
              disabled={busy}
            />
            {authorLines.map((l) => (
              <Typography key={l} variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                {l}
              </Typography>
            ))}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, px: 3, pb: 2, '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } }, '& .MuiButton-root': { minHeight: 44, width: { xs: '100%', sm: 'auto' } } }}>
        {!editing ? (
          <>
            <Button onClick={onClose}>Close</Button>
            {canEdit && ctx && (
              <Button variant="outlined" startIcon={<EditIcon />} onClick={startEdit}>
                Edit
              </Button>
            )}
          </>
        ) : (
          <>
            {filesUnderWay > 0 && (
              <Typography variant="body2" color="text.secondary" role="status" id="context-files-under-way" sx={{ mr: { sm: 'auto' }, order: { xs: 1, sm: 0 } }}>
                {filesUnderWay === 1 ? 'You can save when the file is read.' : `You can save when the ${filesUnderWay} files are read.`}
              </Typography>
            )}
            <Button onClick={() => setEditing(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="contained" onClick={() => void submit()} disabled={busy || filesUnderWay > 0} aria-describedby={filesUnderWay > 0 ? 'context-files-under-way' : undefined} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
              {confirmLabel}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

interface EditContextProps {
  draft: ContextDraft;
  owner?: ContextFileOwner;
  limits?: ContextLimits;
  purpose: 'model' | 'request';
  choice: 'request' | 'save';
  onChoice: (choice: 'request' | 'save') => void;
  saveNow: boolean;
  /** The saved context is one untitled text. */
  savedPlain: boolean;
  /** The draft started from a text for this request, not from the saved context. */
  overridden: boolean;
  onReset: () => void;
  disabled: boolean;
}

/** Its own component: only it renders when a file is added or the size is known. */
function EditContext({ draft, owner, limits, purpose, choice, onChoice, saveNow, savedPlain, overridden, onReset, disabled }: EditContextProps) {
  const meter = useContextMeasure(draft);
  const added = useAddedParts(draft);
  const touched = useDraftTouched(draft);
  // Without `saveNow` the save travels with the run, which carries one text
  const canSave = saveNow || (savedPlain && added.length === 0);
  useEffect(() => {
    if (!canSave && choice === 'save') onChoice('request');
  }, [canSave, choice, onChoice]);

  return (
    <>
      <GenerationContextEditor draft={draft} owner={owner} limits={limits} marksNew label="Context" autoFocus disabled={disabled} maxHeight="45vh" />
      {purpose === 'request' && (touched || overridden) && (
        <Link component="button" type="button" variant="body2" onClick={onReset} sx={{ display: 'inline-flex', alignItems: 'center', alignSelf: 'flex-start', gap: 0.5, minHeight: 44 }}>
          <ResetIcon sx={{ fontSize: 16 }} aria-hidden /> Reset to the saved context
        </Link>
      )}
      <ContextSizeMeter meter={meter} overConsequence={purpose === 'model' ? 'You can save it, but AI runs and suggestions are refused until it is shorter.' : 'The request will be refused. Shorten the text or remove a file.'} />
      {purpose === 'request' && (
        <RadioGroup value={choice} onChange={(e) => onChoice(e.target.value as 'request' | 'save')} aria-label="Where this context is used">
          <FormControlLabel
            value="request"
            control={<Radio sx={{ width: 44, height: 44 }} />}
            sx={{ alignItems: 'flex-start', mr: 0 }}
            label={
              <Box sx={{ pt: 1.25 }}>
                <Typography variant="body2">Use for this request only</Typography>
                <Typography variant="caption" color="text.secondary">
                  The model&apos;s saved context does not change.
                </Typography>
              </Box>
            }
          />
          <FormControlLabel
            value="save"
            disabled={!canSave}
            control={<Radio sx={{ width: 44, height: 44 }} />}
            sx={{ alignItems: 'flex-start', mr: 0 }}
            label={
              <Box sx={{ pt: 1.25 }}>
                <Typography variant="body2">Save as the model&apos;s context</Typography>
                <Typography variant="caption" color="text.secondary">
                  {canSave
                    ? 'Replaces it for everyone who uses this model. Recorded as edited by you.'
                    : savedPlain
                      ? 'Not offered here with files: a run saves one text, so they would no longer be files. Use the Context button of the model.'
                      : 'Not offered here: the saved context has parts or files, and saving one text would replace them. Use the Context button of the model.'}
                </Typography>
              </Box>
            }
          />
        </RadioGroup>
      )}
    </>
  );
}
