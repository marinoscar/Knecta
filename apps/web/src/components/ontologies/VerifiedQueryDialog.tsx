import { useEffect, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { ApiError } from '../../services/api';

export interface VerifiedQueryFormValues {
  question: string;
  sql: string;
  notes: string;
}

export interface VerifiedQueryDialogProps {
  open: boolean;
  title: string;
  initial: VerifiedQueryFormValues;
  /** Saves the pair; a rejected promise shows its message (and the dry-run error) in the dialog. */
  onSubmit: (values: VerifiedQueryFormValues) => Promise<void>;
  onClose: () => void;
  submitLabel?: string;
}

/** Why the server refused the save: the message and, for a failed check, the warehouse's reason. */
export function describeSaveError(err: unknown): string {
  if (err instanceof ApiError) {
    const details = err.details as { error?: string } | undefined;
    return details?.error ? `${err.message}: ${details.error}` : err.message;
  }
  return err instanceof Error ? err.message : 'Could not save the verified query';
}

/**
 * Add or edit a verified question and SQL pair (DA2.15). Used by "Mark as
 * verified" on a chat answer and by the ontology's Verified queries tab.
 */
export function VerifiedQueryDialog({ open, title, initial, onSubmit, onClose, submitLabel = 'Save' }: VerifiedQueryDialogProps) {
  const [values, setValues] = useState<VerifiedQueryFormValues>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setValues(initial);
      setError(null);
      setSaving(false);
    }
    // Reset only when the dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const canSave = values.question.trim().length >= 3 && values.sql.trim().length > 0 && !saving;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSubmit({ question: values.question.trim(), sql: values.sql.trim(), notes: values.notes.trim() });
    } catch (err) {
      setError(describeSaveError(err));
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="md" aria-labelledby="verified-query-dialog-title">
      <DialogTitle id="verified-query-dialog-title">{title}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            Verified queries change answers for everyone who uses this ontology: the Data Agent follows them for
            similar questions. Saving checks that the SQL is one read-only statement and runs a dry run on the
            warehouse.
          </Typography>
          {error && (
            <Alert severity="error" role="alert">
              {error}
            </Alert>
          )}
          <TextField
            label="Question"
            value={values.question}
            onChange={(e) => setValues((v) => ({ ...v, question: e.target.value }))}
            required
            fullWidth
            multiline
            minRows={1}
            inputProps={{ maxLength: 2000 }}
          />
          <TextField
            label="SQL"
            value={values.sql}
            onChange={(e) => setValues((v) => ({ ...v, sql: e.target.value }))}
            required
            fullWidth
            multiline
            minRows={6}
            inputProps={{ maxLength: 20000, spellCheck: false, style: { fontFamily: 'monospace' } }}
          />
          <TextField
            label="Notes (optional)"
            helperText="Guidance for the agent, for example a business rule such as “active customers exclude test accounts”."
            value={values.notes}
            onChange={(e) => setValues((v) => ({ ...v, notes: e.target.value }))}
            fullWidth
            multiline
            minRows={2}
            inputProps={{ maxLength: 4000 }}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void handleSave()} disabled={!canSave}>
          {saving ? 'Checking…' : submitLabel}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
