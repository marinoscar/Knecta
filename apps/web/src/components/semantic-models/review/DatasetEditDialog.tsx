/**
 * Edit one dataset of the model (SMQ.12): display name, description,
 * synonyms and instructions for AI. Source and keys come from the database
 * and stay as they are. The edit is written into a copy of the Ossie
 * document and saved with `PATCH /semantic-models/:id` and `If-Match`: a 409
 * asks to reload, a 422 lists the problems. Closing with unsaved changes
 * asks first. Full screen on a phone.
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, AlertTitle, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, TextField } from '@mui/material';
import { ApiError, updateSemanticModel } from '../../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion } from '../../../services/semanticModelElements';
import { useBreakpoint, useConfirm } from '../../../ui';
import { applyDatasetEdit, datasetView, findDataset, type DatasetEdit } from './datasetDocument';
import { problemsOf } from './ossieProblems';

export interface DatasetEditDialogProps {
  open: boolean;
  modelId: string;
  document: Record<string, unknown> | null;
  modelVersion: number;
  datasetKey: string;
  onClose: () => void;
  onSaved: () => void;
  onReload: () => void;
}

const splitList = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export function DatasetEditDialog({ open, modelId, document, modelVersion, datasetKey, onClose, onSaved, onReload }: DatasetEditDialogProps) {
  const { isPhone } = useBreakpoint();
  const confirm = useConfirm();
  const start = useMemo(() => {
    const v = datasetView(findDataset(document, datasetKey), datasetKey);
    return { label: v.label, description: v.description, synonyms: v.synonyms.join(', '), instructions: v.instructions };
  }, [document, datasetKey]);
  const [values, setValues] = useState(start);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValues(start);
    setStale(false);
    setProblems([]);
    setError(null);
  }, [open, start]);

  const dirty = JSON.stringify(values) !== JSON.stringify(start);
  const set = (k: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [k]: e.target.value }));

  const close = async () => {
    if (saving) return;
    if (dirty && !(await confirm({ title: 'Discard your changes?', body: `Your unsaved changes to ${datasetKey} are lost.`, confirmLabel: 'Discard', destructive: true }))) return;
    onClose();
  };

  const save = async () => {
    if (!document) return;
    setSaving(true);
    setStale(false);
    setProblems([]);
    setError(null);
    try {
      const edit: DatasetEdit = { label: values.label, description: values.description, synonyms: splitList(values.synonyms), instructions: values.instructions };
      await updateSemanticModel(modelId, { model: applyDatasetEdit(document, datasetKey, edit) }, modelVersion);
      onSaved();
    } catch (err) {
      if (isStaleVersion(err)) setStale(true);
      else if (err instanceof ApiError && err.status === 422) setProblems(problemsOf(err));
      else setError(err instanceof Error ? err.message : 'The dataset could not be saved');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={() => void close()} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="dataset-edit-title">
      <DialogTitle id="dataset-edit-title" sx={{ overflowWrap: 'anywhere' }}>
        Edit {datasetKey}
      </DialogTitle>
      <DialogContent>
        <Box
          component="form"
          id="dataset-edit-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
          sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}
        >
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
          <TextField label="Display name" value={values.label} onChange={set('label')} />
          <TextField label="Description" value={values.description} onChange={set('description')} multiline minRows={2} />
          <TextField label="Synonyms" value={values.synonyms} onChange={set('synonyms')} helperText="Separate them with commas" />
          <TextField label="Instructions for AI" value={values.instructions} onChange={set('instructions')} multiline minRows={2} />
        </Box>
      </DialogContent>
      <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={() => void close()} disabled={saving}>
          Cancel
        </Button>
        <Button
          type="submit"
          form="dataset-edit-form"
          variant="contained"
          disabled={saving || !dirty || !document}
          startIcon={saving ? <CircularProgress size={16} /> : undefined}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
