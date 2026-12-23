/**
 * The generation context of a model (SMS.3, mocks 03 and 04).
 *
 * It opens in read mode: the text, who saved it and who edited it, its
 * length, and Close and Edit. Edit shows the text box. There is no length
 * limit.
 *
 * A context of several parts, or of a file (#642), is shown joined. Saving
 * the text box would replace the parts with one text, so for such a context
 * the model's context is read only here, and a request can change it for that
 * request but not save it.
 *
 * - `purpose="model"` (the model header): Save writes it with
 *   `PUT /semantic-models/:id/context` and `If-Match`; a stale version shows
 *   the shared stale message.
 * - `purpose="request"` (a suggestion or a regeneration): Edit offers "Use for
 *   this request only" (default) or "Save as the model's context", and a link
 *   back to the saved text. The choice goes to `onApply` as `{ override,
 *   save }`: `override` null means the model's saved context. With `saveNow`
 *   (suggestions) a save is written here first; without it (regeneration) the
 *   caller sends `saveContext` with the run.
 */
import { useCallback, useEffect, useState } from 'react';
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
  TextField,
  Typography,
} from '@mui/material';
import { Close as CloseIcon, Edit as EditIcon, Undo as ResetIcon } from '@mui/icons-material';
import { useBreakpoint } from '../../../ui';
import {
  contextAuthorLines,
  contextErrorMessage,
  getGenerationContext,
  isPlainContext,
  saveGenerationContext,
  type GenerationContext,
} from '../../../services/semanticModelSuggestions';
import { isStaleVersion } from '../../../services/semanticModelElements';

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
  const { isPhone } = useBreakpoint();
  const [ctx, setCtx] = useState<GenerationContext | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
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

  const saved = ctx?.context ?? '';
  const shown = purpose === 'request' && override !== null ? override : saved;
  // One text box can hold it without losing a part, a file name or who added it
  const plain = !ctx || isPlainContext(ctx);
  const editable = canEdit && (purpose === 'request' || plain);

  const startEdit = () => {
    setText(shown);
    setChoice('request');
    setError(null);
    setStale(false);
    setEditing(true);
  };

  const put = async (value: string): Promise<GenerationContext | null> => {
    try {
      const result = await saveGenerationContext(modelId, value, modelVersion ?? ctx?.modelVersion ?? 0);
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
      const ok = await put(text);
      setBusy(false);
      if (ok) setEditing(false);
      return;
    }
    // A request: the saved text unchanged means "the model's context"
    if (choice === 'request' || !saveNow) {
      const same = text === saved;
      onApply?.(same ? { override: null, save: false } : { override: text, save: choice === 'save' });
      return;
    }
    setBusy(true);
    const ok = await put(text);
    setBusy(false);
    if (ok) onApply?.({ override: null, save: true });
  };

  const authorLines = ctx ? contextAuthorLines(ctx) : [];
  const subtitle = `${modelName ? `${modelName} · ` : ''}sent with generation runs and suggestions`;
  const confirmLabel =
    purpose === 'model' ? 'Save' : choice === 'save' ? (saveNow ? 'Save and use' : 'Save and use for this run') : 'Use for this request';

  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="generation-context-title">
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
            {purpose === 'model' && canEdit && !plain && (
              <Alert severity="info">
                This context has {ctx.parts.length === 1 ? 'a named part or a file' : `${ctx.parts.length} parts`}, so it cannot be edited here: saving it as one text would lose{' '}
                {ctx.parts.length === 1 ? 'its name' : 'them'}.
              </Alert>
            )}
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
            <TextField
              label="Context"
              multiline
              minRows={6}
              maxRows={16}
              autoFocus
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Business domain, audience, glossary, naming conventions, what to ignore."
              inputProps={{ 'aria-describedby': 'context-counter' }}
            />
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: -0.5 }}>
              {purpose === 'request' && text !== saved && (
                <Link component="button" type="button" variant="caption" onClick={() => setText(saved)} sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minHeight: 32 }}>
                  <ResetIcon sx={{ fontSize: 16 }} aria-hidden /> Reset to the saved context
                </Link>
              )}
              <Typography id="context-counter" variant="caption" color="text.secondary" sx={{ ml: 'auto' }}>
                {characters(text.length)}
              </Typography>
            </Box>
            {purpose === 'request' && (
              <RadioGroup value={choice} onChange={(e) => setChoice(e.target.value as 'request' | 'save')} aria-label="Where this context is used">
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
                  disabled={!plain}
                  control={<Radio sx={{ width: 44, height: 44 }} />}
                  sx={{ alignItems: 'flex-start', mr: 0 }}
                  label={
                    <Box sx={{ pt: 1.25 }}>
                      <Typography variant="body2">Save as the model&apos;s context</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {plain
                          ? 'Replaces it for everyone who uses this model. Recorded as edited by you.'
                          : 'Not offered here: the saved context has parts or files, and saving one text would replace them.'}
                      </Typography>
                    </Box>
                  }
                />
              </RadioGroup>
            )}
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
            {editable && ctx && (
              <Button variant="outlined" startIcon={<EditIcon />} onClick={startEdit}>
                Edit
              </Button>
            )}
          </>
        ) : (
          <>
            <Button onClick={() => setEditing(false)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="contained" onClick={() => void submit()} disabled={busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
              {confirmLabel}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}
