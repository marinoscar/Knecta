/**
 * #466 "Accept all" on the Datasets tab (mocks 08, 09 and 10 of
 * `docs/ux/mocks/semantic-model-suggestions/`): accepts every dataset and
 * field still waiting for review, of the whole model or of one dataset.
 *
 * The numbers come from a dry run of the same request
 * (`POST /elements/bulk` with `dryRun: true`), so the dialog shows what will
 * happen: counts by kind, the waiting elements left out because a check
 * failed, and the rejected ones, which stay rejected. "Include elements whose
 * checks failed" (off by default) asks the dry run again. The primary button
 * names the exact number ("Accept 143") and is disabled at 0.
 *
 * The apply sends `If-Match` with the model version; a stale version shows
 * the standard sentence with Reload. Relationships and metrics are never in
 * scope: they keep their own tabs.
 *
 * On a phone the dialog is a bottom sheet with full-width buttons and 44 px
 * targets.
 */
import { useEffect, useId, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControlLabel,
  Skeleton,
  Typography,
} from '@mui/material';
import { useBreakpoint } from '../../../ui';
import {
  acceptAll,
  isStaleVersion,
  listElements,
  previewAcceptAll,
  STALE_VERSION_MESSAGE,
  writeErrorMessage,
  type AcceptAllCounts,
  type ModelElement,
} from '../../../services/semanticModelElements';
import { CodeText } from './ReviewParts';
import { reasonSentence } from './reasonSentences';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const num = (n: number) => n.toLocaleString('en-US');

/** Failed fields named in the one-dataset dialog. */
const FAILED_NAMES_SHOWN = 5;

export interface AcceptAllDialogProps {
  open: boolean;
  modelId: string;
  modelVersion: number;
  /** One dataset and its fields; every dataset when absent. */
  dataset?: string;
  /** Fields the dataset has in the model, for the title of the one-dataset dialog. */
  datasetFieldCount?: number;
  onClose: () => void;
  /** After the apply: the counts it took. */
  onAccepted: (result: AcceptAllCounts) => void;
  /** Load the latest model (after a stale-version answer). */
  onReload: () => void;
}

export function AcceptAllDialog({ open, modelId, modelVersion, dataset, datasetFieldCount, onClose, onAccepted, onReload }: AcceptAllDialogProps) {
  const { isPhone } = useBreakpoint();
  const titleId = useId();
  const bodyId = useId();
  const [includeFailed, setIncludeFailed] = useState(false);
  const [preview, setPreview] = useState<AcceptAllCounts | null>(null);
  /** Waiting elements whose checks failed, from the dry run without them (the checkbox label). */
  const [failedCount, setFailedCount] = useState<number | null>(null);
  const [failedFields, setFailedFields] = useState<ModelElement[]>([]);
  const [loading, setLoading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<{ message: string; stale: boolean } | null>(null);
  const request = useRef(0);

  // A fresh dialog starts with the checkbox off
  useEffect(() => {
    if (open) {
      setIncludeFailed(false);
      setPreview(null);
      setFailedCount(null);
      setFailedFields([]);
      setError(null);
    }
  }, [open, dataset]);

  // The dry run, again when the checkbox changes
  useEffect(() => {
    if (!open) return;
    const id = ++request.current;
    setLoading(true);
    setError(null);
    previewAcceptAll(modelId, { dataset, includeFailedChecks: includeFailed }, modelVersion)
      .then((result) => {
        if (id !== request.current) return;
        setPreview(result);
        if (!includeFailed) setFailedCount(result.excluded?.failedChecks ?? 0);
      })
      .catch((err) => {
        if (id === request.current) setError({ message: writeErrorMessage(err), stale: isStaleVersion(err) });
      })
      .finally(() => {
        if (id === request.current) setLoading(false);
      });
  }, [open, modelId, modelVersion, dataset, includeFailed]);

  // One dataset: name the fields whose checks failed (first few)
  useEffect(() => {
    if (!open || !dataset || !failedCount) {
      setFailedFields([]);
      return;
    }
    let live = true;
    listElements(modelId, { kind: 'field', dataset, status: 'needs_review', check: 'failed', pageSize: FAILED_NAMES_SHOWN })
      .then((page) => live && setFailedFields(page.items))
      .catch(() => live && setFailedFields([]));
    return () => {
      live = false;
    };
  }, [open, modelId, dataset, failedCount]);

  const total = preview?.counts.total ?? 0;
  const rejected = preview?.excluded?.rejected ?? 0;
  const failed = failedCount ?? 0;
  const canApply = !loading && !applying && preview !== null && total > 0 && !error?.stale;

  const apply = async () => {
    setApplying(true);
    setError(null);
    try {
      const result = await acceptAll(modelId, { dataset, includeFailedChecks: includeFailed }, modelVersion);
      onAccepted(result);
    } catch (err) {
      setError({ message: writeErrorMessage(err), stale: isStaleVersion(err) });
    } finally {
      setApplying(false);
    }
  };

  const close = () => {
    if (!applying) onClose();
  };

  const title = dataset
    ? datasetFieldCount !== undefined
      ? `Accept the ${dataset} dataset and its ${plural(datasetFieldCount, 'field', 'fields')}?`
      : `Accept the ${dataset} dataset and its fields?`
    : 'Accept everything in all datasets?';

  const checkbox = (failed > 0 || includeFailed) && (
    <Box sx={{ mt: 2 }}>
      <FormControlLabel
        sx={{ alignItems: 'flex-start', mr: 0, '& .MuiCheckbox-root': { mt: -0.75 } }}
        control={
          <Checkbox
            checked={includeFailed}
            onChange={(e) => setIncludeFailed(e.target.checked)}
            disabled={applying}
            sx={{ width: 44, height: 44 }}
          />
        }
        label={
          <Box sx={{ pt: 0.5 }}>
            <Typography variant="body1">Include elements whose checks failed ({num(failed)})</Typography>
            <Typography variant="body2" color="text.secondary">
              Off: they stay waiting for review, so you look at each one.
            </Typography>
            {dataset &&
              failedFields.map((f) => (
                <Typography key={f.id} variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  <CodeText>{f.name}</CodeText>: {reasonSentence(f.reasonCode) ?? 'a check failed.'}
                </Typography>
              ))}
          </Box>
        }
      />
    </Box>
  );

  const errorAlert = error && (
    <Alert
      severity={error.stale ? 'warning' : 'error'}
      role="alert"
      sx={{ mt: 2 }}
      action={
        error.stale ? (
          <Button
            color="inherit"
            size="small"
            onClick={() => {
              onClose();
              onReload();
            }}
            sx={{ minHeight: 44 }}
          >
            Reload
          </Button>
        ) : undefined
      }
    >
      {error.stale ? STALE_VERSION_MESSAGE : error.message}
    </Alert>
  );

  const countRow = (label: string, value: number, muted = false) => (
    <Box
      component="li"
      sx={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 2,
        px: 2,
        py: 1.25,
        '&:not(:last-of-type)': { borderBottom: 1, borderColor: 'divider' },
      }}
    >
      <Typography variant="body1" color={muted ? 'text.secondary' : 'text.primary'}>
        {label}
      </Typography>
      <Typography variant="h6" component="span" color={muted ? 'text.secondary' : 'text.primary'} sx={{ fontVariantNumeric: 'tabular-nums' }}>
        {num(value)}
      </Typography>
    </Box>
  );

  const allBody = (
    <>
      <DialogContentText id={bodyId}>Every dataset and field still waiting for review is accepted in one step.</DialogContentText>
      {preview === null && loading ? (
        <Skeleton variant="rounded" height={140} sx={{ mt: 2 }} />
      ) : preview ? (
        <Box component="ul" aria-label="What is accepted" sx={{ listStyle: 'none', m: 0, mt: 2, p: 0, border: 1, borderColor: 'divider', borderRadius: 1 }}>
          {countRow('Datasets', preview.counts.dataset)}
          {countRow('Fields', preview.counts.field)}
          {failed > 0 && (includeFailed ? countRow('Elements whose checks failed, included', failed, true) : countRow('Fields whose checks failed, left out', failed, true))}
        </Box>
      ) : null}
      {checkbox}
      <Box component="ul" sx={{ mt: 2, mb: 0, pl: 3, '& li': { mb: 0.5 } }}>
        <Typography component="li" variant="body2">
          Rejected elements stay rejected{preview ? ` (${num(rejected)})` : ''}.
        </Typography>
        <Typography component="li" variant="body2">
          Relationships and metrics are not touched: review them in their tabs.
        </Typography>
        <Typography component="li" variant="body2">
          You can undo it per element with Reopen.
        </Typography>
      </Box>
    </>
  );

  const datasetBody = (
    <>
      <DialogContentText id={bodyId}>
        Accepts the dataset and every field of it still waiting for review:{' '}
        {preview ? (
          <Box component="strong" sx={{ color: 'text.primary' }}>
            {plural(preview.counts.dataset, 'dataset', 'datasets')}, {plural(preview.counts.field, 'field', 'fields')}
          </Box>
        ) : (
          '…'
        )}
        . Fields already accepted are not changed.
      </DialogContentText>
      {checkbox}
      <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
        Rejected fields stay rejected{preview ? ` (${num(rejected)})` : ''}. Undo per field with Reopen.
      </Typography>
    </>
  );

  return (
    <Dialog
      open={open}
      onClose={close}
      fullWidth
      maxWidth={dataset ? 'xs' : 'sm'}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      sx={isPhone ? { '& .MuiDialog-container': { alignItems: 'flex-end' } } : undefined}
      PaperProps={{
        sx: isPhone
          ? {
              m: 0,
              width: '100%',
              maxWidth: '100%',
              maxHeight: '90vh',
              borderRadius: 0,
              borderTopLeftRadius: 16,
              borderTopRightRadius: 16,
              pb: 'env(safe-area-inset-bottom)',
            }
          : undefined,
      }}
    >
      <DialogTitle id={titleId} sx={{ overflowWrap: 'anywhere' }}>
        {title}
      </DialogTitle>
      <DialogContent>
        {dataset ? datasetBody : allBody}
        {!loading && preview && total === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
            Nothing is waiting for review{failed > 0 && !includeFailed ? ' except elements whose checks failed' : ''}.
          </Typography>
        )}
        {errorAlert}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } } }}>
        <Button onClick={close} disabled={applying} sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: 44 }}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={() => void apply()}
          disabled={!canApply}
          startIcon={applying ? <CircularProgress size={16} color="inherit" aria-hidden /> : undefined}
          sx={{ width: { xs: '100%', sm: 'auto' }, minHeight: 44 }}
        >
          {preview ? `Accept ${num(total)}` : 'Accept'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
