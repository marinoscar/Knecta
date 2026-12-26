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
import { useModelSources } from '../../hooks/useModelSources';
import { ConnectionChoice } from './ConnectionChoice';
import { sourceRefusalOf, sourceRefusalText } from './verifiedQuerySource';

export interface VerifiedQueryFormValues {
  question: string;
  sql: string;
  notes: string;
  /**
   * The source of the semantic model that a person chose (#648). In `initial`,
   * the stored one. In a submit when it or the SQL changed; null clears it.
   */
  sourceKey?: string | null;
}

export interface VerifiedQueryDialogProps {
  open: boolean;
  title: string;
  initial: VerifiedQueryFormValues;
  /** Saves the pair; a rejected promise shows its message (and the dry-run error) in the dialog. */
  onSubmit: (values: VerifiedQueryFormValues) => Promise<void>;
  onClose: () => void;
  submitLabel?: string;
  /** The model of the ontology: gives the connections their names. */
  semanticModelId?: string | null;
  /** What to look at before saving, from the pair as it is edited. It never blocks saving. */
  warningsFor?: (pair: Pick<VerifiedQueryFormValues, 'question' | 'sql'>) => string[];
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
export function VerifiedQueryDialog({ open, title, initial, onSubmit, onClose, submitLabel = 'Save', semanticModelId, warningsFor }: VerifiedQueryDialogProps) {
  const [values, setValues] = useState<VerifiedQueryFormValues>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** The connections to choose from; null while there is nothing to choose. */
  const [choices, setChoices] = useState<string[] | null>(null);
  const [mustChoose, setMustChoose] = useState(false);
  const stored = initial.sourceKey ?? '';
  const [sourceKey, setSourceKey] = useState(stored);
  const refusal = sourceRefusalOf(error);
  /** Said at the Connection field, where the person has to act; every other error at the top. */
  const choiceError = refusal && refusal.kind !== 'cross_source' ? sourceRefusalText(refusal, (key) => key) : null;
  const sources = useModelSources(semanticModelId, open && (stored !== '' || choices !== null || refusal !== null));

  useEffect(() => {
    if (open) {
      setValues(initial);
      setError(null);
      setSaving(false);
      setChoices(null);
      setMustChoose(false);
      setSourceKey(stored);
    }
    // Reset only when the dialog opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const canSave = values.question.trim().length >= 3 && values.sql.trim().length > 0 && !saving;

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSubmit({
        question: values.question.trim(),
        sql: values.sql.trim(),
        notes: values.notes.trim(),
        // A stored choice does not speak for changed SQL, so it is sent again with it
        ...(sourceKey !== stored || (stored !== '' && values.sql.trim() !== initial.sql.trim()) ? { sourceKey: sourceKey || null } : {}),
      });
    } catch (err) {
      setError(err);
      const refused = sourceRefusalOf(err);
      if (refused && refused.kind !== 'cross_source') {
        setChoices(refused.sourceKeys);
        setMustChoose(true);
        // What the API refused is not offered as the answer again
        if (refused.kind === 'invalid') setSourceKey('');
      }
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
          {error !== null && choiceError === null && (
            <Alert severity="error" role="alert">
              {refusal ? sourceRefusalText(refusal, sources.nameOf) : describeSaveError(error)}
            </Alert>
          )}
          {warningsFor?.(values).map((warning) => (
            <Alert key={warning} severity="warning" variant="outlined">
              {warning}
            </Alert>
          ))}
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
          {(choices !== null || stored !== '') && (
            <ConnectionChoice
              sourceKeys={choices ?? sources.sources?.map((s) => s.key) ?? []}
              value={sourceKey}
              onChange={(key) => {
                setSourceKey(key);
                // The reason stands until it is answered
                if (key && choiceError !== null) setError(null);
              }}
              error={choiceError}
              emptyLabel={mustChoose ? 'Choose a connection' : 'Let the SQL tell'}
              helperText="The connection of the semantic model that runs this SQL."
              disabled={saving}
              sources={sources}
            />
          )}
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
