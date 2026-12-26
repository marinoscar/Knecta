import { useEffect, useId, useRef, useState } from 'react';
import {
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormHelperText,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { deleteAnswerReview, putAnswerReview } from '../../services/api';
import type { AnswerFeedbackQueueItem, AnswerReview, AnswerReviewCause, AnswerReviewOutcome } from '../../types';
import { useReviewConcepts, useReviewDatasets } from '../../hooks/useAnswerReviewNames';
import { ErrorBanner, useBreakpoint, useConfirm } from '../../ui';
import { ReviewNamePicker } from './ReviewNamePicker';
import {
  REVIEW_CAUSES,
  REVIEW_FIELDS,
  REVIEW_MAX_NOTE,
  REVIEW_OUTCOMES,
  fieldErrorsOf,
  localErrors,
  toFormValues,
  toPayload,
  type ReviewField,
  type ReviewFieldErrors,
  type ReviewFormValues,
} from './answerReviewModel';

export interface AnswerReviewDialogProps {
  ontologyId: string;
  /** The answer, a queue item or the answer page's; the form starts from its `review`. Mount the dialog per item (`key`). */
  item: Pick<AnswerFeedbackQueueItem, 'messageId' | 'question' | 'sql' | 'review' | 'tracesPurged'>;
  onSaved: (review: AnswerReview) => void;
  onRemoved: () => void;
  onClose: () => void;
}

/**
 * Record the correct answer (DIAG2.3): what went wrong, what was expected and
 * whether to keep the answer's traces. It changes neither the feedback status
 * nor a verified query. The API replaces the whole review on every save.
 */
export function AnswerReviewDialog({ ontologyId, item, onSaved, onRemoved, onClose }: AnswerReviewDialogProps) {
  const { isPhone } = useBreakpoint();
  const confirm = useConfirm();
  const uid = useId();
  const { review } = item;
  const [start] = useState<ReviewFormValues>(() => toFormValues(review));
  const [values, setValues] = useState(start);
  const [errors, setErrors] = useState<ReviewFieldErrors>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const datasets = useReviewDatasets(ontologyId, start.expectedDatasets);
  const concepts = useReviewConcepts(ontologyId, start.expectedConcepts);
  const contentRef = useRef<HTMLDivElement>(null);
  const focusError = useRef(false);

  const id = (field: ReviewField) => `${uid}-${field}`;
  const dirty = JSON.stringify(values) !== JSON.stringify(start);
  const set = <K extends ReviewField>(field: K, value: ReviewFormValues[K]) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
  };

  // A refused save takes the reviewer to the first field that needs attention.
  useEffect(() => {
    if (!focusError.current || busy) return;
    focusError.current = false;
    const first = REVIEW_FIELDS.find((f) => errors[f]);
    if (first) document.getElementById(id(first))?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [errors, busy]);

  // Reloading or leaving the site would lose unsaved input too.
  useEffect(() => {
    if (!dirty) return undefined;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  const refuse = (fields: ReviewFieldErrors) => {
    focusError.current = true;
    setErrors(fields);
  };

  const fail = (message: string) => {
    setError(message);
    contentRef.current?.scrollTo?.({ top: 0 });
  };

  const close = async () => {
    if (busy) return;
    if (dirty && !(await confirm({ title: 'Discard your changes?', body: 'What you entered in this review is not saved.', confirmLabel: 'Discard', cancelLabel: 'Keep editing', destructive: true }))) return;
    onClose();
  };

  const save = async () => {
    setError(null);
    const own = localErrors(values);
    if (Object.keys(own).length > 0 || !values.rootCause) return refuse(own);
    setErrors({});
    setBusy('save');
    try {
      onSaved(await putAnswerReview(ontologyId, item.messageId, toPayload(values, values.rootCause)));
    } catch (err) {
      const fields = fieldErrorsOf(err);
      if (fields) refuse(fields);
      else fail(err instanceof Error ? err.message : 'Failed to save the review');
      setBusy(null);
    }
  };

  const remove = async () => {
    const ok = await confirm({
      title: 'Remove this review?',
      body: `The recorded cause and correct answer are deleted for every reviewer.${review?.keepTraces ? ' The AI traces kept for this answer will then follow normal deletion.' : ''} The feedback itself stays in the queue.`,
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    setBusy('remove');
    try {
      await deleteAnswerReview(ontologyId, item.messageId);
      onRemoved();
    } catch (err) {
      fail(err instanceof Error ? err.message : 'Failed to remove the review');
      setBusy(null);
    }
  };

  const cause = REVIEW_CAUSES.find((c) => c.value === values.rootCause);
  const purged = item.tracesPurged;
  const disabled = busy !== null;
  const helpSx = { overflowWrap: 'anywhere' } as const;

  return (
    <Dialog open onClose={() => void close()} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby={`${uid}-title`}>
      <DialogTitle id={`${uid}-title`}>{review ? 'Edit review' : 'Record the correct answer'}</DialogTitle>
      <DialogContent ref={contentRef}>
        <Stack spacing={2.5} sx={{ pt: 1 }}>
          <Box>
            <Typography sx={{ fontWeight: 500, overflowWrap: 'anywhere' }}>{item.question || 'Question not available'}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              All reviewers of this ontology share this review. Saving it does not change the status of the feedback and does not create a verified query.
            </Typography>
          </Box>
          {error && (
            <Box sx={{ '& > *': { mb: '0 !important' } }}>
              <ErrorBanner error={error} onClose={() => setError(null)} />
            </Box>
          )}

          <FormControl required fullWidth error={Boolean(errors.rootCause)} disabled={disabled}>
            <InputLabel id={`${uid}-cause-label`}>What went wrong</InputLabel>
            <Select
              id={id('rootCause')}
              labelId={`${uid}-cause-label`}
              label="What went wrong"
              value={values.rootCause}
              onChange={(e) => set('rootCause', e.target.value as AnswerReviewCause)}
              renderValue={() => cause?.label ?? ''}
              SelectDisplayProps={{ 'aria-describedby': `${uid}-cause-help` }}
              MenuProps={{ PaperProps: { sx: { maxHeight: 420 } } }}
            >
              {REVIEW_CAUSES.map((c) => (
                <MenuItem key={c.value} value={c.value} sx={{ minHeight: 44, whiteSpace: 'normal' }}>
                  <Box>
                    <Typography variant="body2" sx={{ fontWeight: 500 }}>
                      {c.label}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" component="p">
                      {c.hint}
                    </Typography>
                  </Box>
                </MenuItem>
              ))}
            </Select>
            <FormHelperText id={`${uid}-cause-help`}>{errors.rootCause?.text ?? cause?.hint ?? 'Choose the main cause.'}</FormHelperText>
          </FormControl>

          <FormControl fullWidth error={Boolean(errors.expectedOutcome)} disabled={disabled}>
            <InputLabel id={`${uid}-outcome-label`} shrink>
              What the agent should have done
            </InputLabel>
            <Select
              id={id('expectedOutcome')}
              labelId={`${uid}-outcome-label`}
              label="What the agent should have done"
              notched
              displayEmpty
              value={values.expectedOutcome}
              onChange={(e) => set('expectedOutcome', e.target.value as AnswerReviewOutcome | '')}
            >
              <MenuItem value="" sx={{ minHeight: 44 }}>
                Not specified
              </MenuItem>
              {REVIEW_OUTCOMES.map((o) => (
                <MenuItem key={o.value} value={o.value} sx={{ minHeight: 44 }}>
                  {o.label}
                </MenuItem>
              ))}
            </Select>
            {errors.expectedOutcome && <FormHelperText>{errors.expectedOutcome.text}</FormHelperText>}
          </FormControl>

          <ReviewNamePicker
            id={id('expectedDatasets')}
            label="Datasets it should have used"
            noun="dataset"
            value={values.expectedDatasets}
            onChange={(names) => set('expectedDatasets', names)}
            options={datasets.options}
            onOpen={datasets.open}
            loading={datasets.loading}
            loadError={datasets.error}
            staleNames={datasets.stale}
            error={errors.expectedDatasets}
            helperText="Type to search the datasets of this ontology."
            disabled={disabled}
          />
          <ReviewNamePicker
            id={id('expectedConcepts')}
            label="Business concepts it should have used"
            noun="concept"
            value={values.expectedConcepts}
            onChange={(names) => set('expectedConcepts', names)}
            options={concepts.options}
            onOpen={concepts.open}
            onSearch={concepts.search}
            loading={concepts.loading}
            loadError={concepts.error}
            staleNames={concepts.stale}
            error={errors.expectedConcepts}
            helperText="Type to search the business concepts of this ontology."
            disabled={disabled}
          />

          <Box>
            <TextField
              id={id('correctedSql')}
              label="Corrected SQL"
              value={values.correctedSql}
              onChange={(e) => set('correctedSql', e.target.value)}
              error={Boolean(errors.correctedSql)}
              helperText={errors.correctedSql?.text ?? 'Checked when you save: one read-only statement, then a dry run on the warehouse. No result rows are stored.'}
              FormHelperTextProps={{ sx: helpSx }}
              fullWidth
              multiline
              minRows={4}
              maxRows={16}
              disabled={disabled}
              inputProps={{ spellCheck: false, autoCapitalize: 'off' }}
              sx={{ '& textarea': { fontFamily: 'monospace', fontSize: { xs: '1rem', sm: '0.875rem' } } }}
            />
            {item.sql && values.correctedSql === '' && (
              <Button size="small" disabled={disabled} onClick={() => set('correctedSql', item.sql ?? '')} sx={{ mt: 0.5, minHeight: { xs: 44, sm: 32 } }}>
                Start from the SQL of the answer
              </Button>
            )}
          </Box>

          <TextField
            id={id('note')}
            label="Note"
            value={values.note}
            onChange={(e) => set('note', e.target.value)}
            error={Boolean(errors.note)}
            helperText={
              <>
                {errors.note ? `${errors.note.text} ` : ''}Appears in full diagnostics downloads. Shareable downloads leave it out. {values.note.trim().length.toLocaleString('en-US')} of{' '}
                {REVIEW_MAX_NOTE.toLocaleString('en-US')} characters.
              </>
            }
            fullWidth
            multiline
            minRows={2}
            maxRows={8}
            disabled={disabled}
          />

          <Box>
            <FormControlLabel
              control={
                <Checkbox
                  id={id('keepTraces')}
                  checked={values.keepTraces}
                  // Nothing is left to keep: it can be switched off, not on.
                  disabled={disabled || (purged && !values.keepTraces)}
                  onChange={(e) => set('keepTraces', e.target.checked)}
                  inputProps={{ 'aria-describedby': `${uid}-traces-help` }}
                />
              }
              label="Keep the AI traces of this answer"
              sx={{ minHeight: 44, mr: 0 }}
            />
            <FormHelperText id={`${uid}-traces-help`} sx={{ mt: 0, ml: 4 }}>
              {errors.keepTraces ? `${errors.keepTraces.text} ` : ''}
              {purged
                ? 'The traces of this answer were already deleted, so there is nothing left to keep.'
                : 'Traces are the prompts and responses of the AI model, and they can hold data values. If you do not keep them, they are deleted after the retention period.'}
            </FormHelperText>
          </Box>
          {review && (
            <Button color="error" onClick={() => void remove()} disabled={disabled} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
              {busy === 'remove' ? 'Removing…' : 'Remove review'}
            </Button>
          )}
        </Stack>
      </DialogContent>
      <DialogActions disableSpacing sx={{ px: 3, py: 2, gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={() => void close()} disabled={disabled}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void save()} disabled={disabled}>
          {busy === 'save' ? 'Checking and saving…' : 'Save review'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
