/**
 * Edit the join of one relationship (SMQ.13): its column pairs, each picked
 * from the fields of the relationship's own two datasets, and its
 * cardinality. Saved with `PATCH /semantic-models/:id` and `If-Match`: a 409
 * asks to reload, a 422 lists the problems. A changed join reads "Not
 * checked" until its proof runs again. Full screen on a phone.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AlertTitle,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { Add as AddIcon, DeleteOutline as RemoveIcon } from '@mui/icons-material';
import { ApiError, updateSemanticModel } from '../../../services/api';
import { STALE_VERSION_MESSAGE, isStaleVersion } from '../../../services/semanticModelElements';
import { useBreakpoint } from '../../../ui';
import {
  applyRelationshipEdit,
  datasetFields,
  findRelationship,
  joinChanged,
  relationshipEditValues,
  type Cardinality,
  type RelationshipEdit,
} from './relationshipDocument';

export interface RelationshipEditDialogProps {
  open: boolean;
  modelId: string;
  document: Record<string, unknown> | null;
  modelVersion: number;
  /** The element key: the relationship name. */
  relationshipKey: string;
  from: string;
  to: string;
  onClose: () => void;
  onSaved: () => void;
  onReload: () => void;
}

function problemsOf(err: ApiError): string[] {
  const d = err.details as { fatalIssues?: string[]; problems?: { pointer: string; message: string }[] } | undefined;
  const list = [...(d?.fatalIssues ?? []), ...(d?.problems ?? []).map((p) => `${p.pointer || '/'}: ${p.message}`)];
  return list.length > 0 ? list : [err.message];
}

const CARDINALITIES: { value: Cardinality; label: string }[] = [
  { value: 'many_to_one', label: 'Many to one' },
  { value: 'one_to_one', label: 'One to one' },
];

export function RelationshipEditDialog({ open, modelId, document, modelVersion, relationshipKey, from, to, onClose, onSaved, onReload }: RelationshipEditDialogProps) {
  const { isPhone } = useBreakpoint();
  const start = useMemo(() => relationshipEditValues(findRelationship(document, relationshipKey)), [document, relationshipKey]);
  const [values, setValues] = useState<RelationshipEdit>(start);
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const fromFields = useMemo(() => datasetFields(document, from), [document, from]);
  const toFields = useMemo(() => datasetFields(document, to), [document, to]);

  useEffect(() => {
    if (!open) return;
    setValues(start);
    setStale(false);
    setProblems([]);
    setError(null);
  }, [open, start]);

  const incomplete = values.pairs.some((p) => !p.from || !p.to);
  const changed = joinChanged(start, values);

  const setPair = (i: number, side: 'from' | 'to', v: string) =>
    setValues((s) => ({ ...s, pairs: s.pairs.map((p, j) => (j === i ? { ...p, [side]: v } : p)) }));

  const save = async () => {
    if (!document || incomplete || !changed) return;
    setSaving(true);
    setStale(false);
    setProblems([]);
    setError(null);
    try {
      await updateSemanticModel(modelId, { model: applyRelationshipEdit(document, relationshipKey, values) }, modelVersion);
      onSaved();
    } catch (err) {
      if (isStaleVersion(err)) setStale(true);
      else if (err instanceof ApiError && err.status === 422) setProblems(problemsOf(err));
      else setError(err instanceof Error ? err.message : 'The relationship could not be saved');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onClose={saving ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="relationship-edit-title">
      <DialogTitle id="relationship-edit-title" sx={{ overflowWrap: 'anywhere' }}>
        Edit {relationshipKey}
      </DialogTitle>
      <DialogContent>
        <Box
          component="form"
          id="relationship-edit-form"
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
          <Typography variant="body2" color="text.secondary">
            Columns of {from} join columns of {to}. A changed join reads Not checked until you run its proof again.
          </Typography>
          {values.pairs.map((p, i) => (
            <Box key={i} role="group" aria-label={`Column pair ${i + 1}`} sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: { xs: 'wrap', sm: 'nowrap' } }}>
              <TextField
                select
                label={`${from} column`}
                value={p.from}
                onChange={(e) => setPair(i, 'from', e.target.value)}
                required
                sx={{ flex: '1 1 160px', minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } }}
              >
                {fromFields.map((f) => (
                  <MenuItem key={f} value={f} sx={{ minHeight: 44 }}>
                    {f}
                  </MenuItem>
                ))}
              </TextField>
              <Typography aria-hidden>=</Typography>
              <TextField
                select
                label={`${to} column`}
                value={p.to}
                onChange={(e) => setPair(i, 'to', e.target.value)}
                required
                sx={{ flex: '1 1 160px', minWidth: 0, '& .MuiInputBase-root': { minHeight: 44 } }}
              >
                {toFields.map((f) => (
                  <MenuItem key={f} value={f} sx={{ minHeight: 44 }}>
                    {f}
                  </MenuItem>
                ))}
              </TextField>
              <IconButton
                aria-label={`Remove column pair ${i + 1}`}
                onClick={() => setValues((s) => ({ ...s, pairs: s.pairs.filter((_, j) => j !== i) }))}
                disabled={values.pairs.length === 1}
                sx={{ width: 44, height: 44 }}
              >
                <RemoveIcon />
              </IconButton>
            </Box>
          ))}
          <Box>
            <Button startIcon={<AddIcon />} onClick={() => setValues((s) => ({ ...s, pairs: [...s.pairs, { from: '', to: '' }] }))} sx={{ minHeight: 44 }}>
              Add a column pair
            </Button>
          </Box>
          <TextField
            select
            label="Cardinality"
            value={values.cardinality}
            onChange={(e) => setValues((s) => ({ ...s, cardinality: e.target.value as Cardinality }))}
            helperText="Many to one: many rows of the first dataset point to one row of the second."
            sx={{ '& .MuiInputBase-root': { minHeight: 44 } }}
          >
            {CARDINALITIES.map((c) => (
              <MenuItem key={c.value} value={c.value} sx={{ minHeight: 44 }}>
                {c.label}
              </MenuItem>
            ))}
          </TextField>
        </Box>
      </DialogContent>
      <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          type="submit"
          form="relationship-edit-form"
          variant="contained"
          disabled={saving || incomplete || !changed || !document}
          startIcon={saving ? <CircularProgress size={16} /> : undefined}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
