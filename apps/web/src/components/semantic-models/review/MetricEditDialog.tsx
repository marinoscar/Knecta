/**
 * Edit one metric of the model (SMQ.11): name, expression, description, the
 * question it answers and synonyms. The edit is written into a copy of the
 * Ossie document and saved with `PATCH /semantic-models/:id` and `If-Match`:
 * a 409 asks to reload, a 422 lists the problems. Full screen on a phone.
 */
import { useEffect, useState } from 'react';
import { Alert, AlertTitle, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { ApiError, updateSemanticModel } from '../../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion } from '../../../services/semanticModelElements';
import { useBreakpoint } from '../../../ui';
import { applyMetricEdit, findMetric, metricEditValues, type MetricEdit } from './metricDocument';

export interface MetricEditDialogProps {
  open: boolean;
  modelId: string;
  /** The stored Ossie document and the version it was loaded at. */
  document: Record<string, unknown> | null;
  modelVersion: number;
  /** The element key: `name` or `dataset::name`. */
  metricKey: string;
  metricName: string;
  onClose: () => void;
  onSaved: () => void;
  /** Reload the model after a stale-version answer. */
  onReload: () => void;
}

/** The problems of a 422: structural issues and Ossie schema problems. */
function problemsOf(err: ApiError): string[] {
  const d = err.details as { fatalIssues?: string[]; problems?: { pointer: string; message: string }[] } | undefined;
  const list = [...(d?.fatalIssues ?? []), ...(d?.problems ?? []).map((p) => `${p.pointer || '/'}: ${p.message}`)];
  return list.length > 0 ? list : [err.message];
}

export function MetricEditDialog({ open, modelId, document, modelVersion, metricKey, metricName, onClose, onSaved, onReload }: MetricEditDialogProps) {
  const { isPhone } = useBreakpoint();
  const [values, setValues] = useState<MetricEdit>(() => metricEditValues(findMetric(document, metricKey), metricName));
  const [synonymText, setSynonymText] = useState('');
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const start = metricEditValues(findMetric(document, metricKey), metricName);
    setValues(start);
    setSynonymText(start.synonyms.join(', '));
    setStale(false);
    setProblems([]);
    setError(null);
  }, [open, document, metricKey, metricName]);

  const set = (k: keyof MetricEdit) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [k]: e.target.value }));
  const nameMissing = values.name.trim() === '';
  const expressionMissing = values.expression.trim() === '';

  const save = async () => {
    if (!document || nameMissing || expressionMissing) return;
    setSaving(true);
    setStale(false);
    setProblems([]);
    setError(null);
    try {
      const synonyms = synonymText.split(',').map((s) => s.trim()).filter(Boolean);
      const next = applyMetricEdit(document, metricKey, { ...values, synonyms });
      await updateSemanticModel(modelId, { model: next }, modelVersion);
      onSaved();
    } catch (err) {
      if (isStaleVersion(err)) setStale(true);
      else if (err instanceof ApiError && err.status === 422) setProblems(problemsOf(err));
      else setError(err instanceof Error ? err.message : 'The metric could not be saved');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="metric-edit-title">
      <DialogTitle id="metric-edit-title" sx={{ overflowWrap: 'anywhere' }}>
        Edit {metricName}
      </DialogTitle>
      <DialogContent>
        <Box component="form" id="metric-edit-form" onSubmit={(e) => { e.preventDefault(); void save(); }} sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}>
          {stale && (
            <Alert severity="warning" action={<Button color="inherit" size="small" onClick={onReload}>Reload</Button>}>
              {STALE_VERSION_MESSAGE}
            </Alert>
          )}
          {problems.length > 0 && (
            <Alert severity="error">
              <AlertTitle>The model would not be valid with this change</AlertTitle>
              <Box component="ul" sx={{ m: 0, pl: 2 }}>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </Box>
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
          <TextField label="Name" value={values.name} onChange={set('name')} required error={nameMissing} helperText={nameMissing ? 'A metric needs a name' : undefined} />
          <TextField
            label="Expression"
            value={values.expression}
            onChange={set('expression')}
            required
            multiline
            minRows={2}
            error={expressionMissing}
            helperText={expressionMissing ? 'A metric needs an expression' : 'SQL over fully qualified dataset.field names'}
            InputProps={{ sx: { fontFamily: 'monospace' } }}
          />
          <TextField label="Description" value={values.description} onChange={set('description')} multiline minRows={2} />
          <TextField label="Question it answers" value={values.question} onChange={set('question')} helperText="The business question, for example: What was revenue last quarter?" />
          <TextField label="Synonyms" value={synonymText} onChange={(e) => setSynonymText(e.target.value)} helperText="Separate them with commas" />
        </Box>
      </DialogContent>
      <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          type="submit"
          form="metric-edit-form"
          variant="contained"
          disabled={saving || nameMissing || expressionMissing || !document}
          startIcon={saving ? <CircularProgress size={16} /> : undefined}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
