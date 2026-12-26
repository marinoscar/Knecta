// Create an access token: a name, a duration and its unit, and a live
// "Expires on …" preview. On success the parent shows the raw token once.
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useState, type FormEvent } from 'react';

import type { CreatePatBody, CreatePatResponse, PatDurationUnit } from '../../types/pat';
import { formatDateTime, useBreakpoint, useDisplayTimeZone } from '../../ui';
import { PAT_DURATION_MAX, PAT_DURATION_MIN, PAT_NAME_MAX, computePatExpiresAt, parsePatDuration } from './patExpiry';

const UNITS: { value: PatDurationUnit; label: string }[] = [
  { value: 'minutes', label: 'Minutes' },
  { value: 'days', label: 'Days' },
  { value: 'months', label: 'Months' },
];

export interface CreatePatDialogProps {
  open: boolean;
  onClose: () => void;
  onCreate: (body: CreatePatBody) => Promise<CreatePatResponse>;
  onCreated: (created: CreatePatResponse) => void;
}

export function CreatePatDialog({ open, onClose, onCreate, onCreated }: CreatePatDialogProps) {
  const { isPhone } = useBreakpoint();
  const timeZone = useDisplayTimeZone();
  const [name, setName] = useState('');
  const [duration, setDuration] = useState('30');
  const [unit, setUnit] = useState<PatDurationUnit>('days');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const durationValue = parsePatDuration(duration);
  const expiresAt = durationValue !== null ? computePatExpiresAt(durationValue, unit) : null;

  const reset = () => {
    setName('');
    setDuration('30');
    setUnit('days');
    setError(null);
  };

  const close = () => {
    if (submitting) return;
    reset();
    onClose();
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a name for the token.');
      return;
    }
    if (trimmed.length > PAT_NAME_MAX) {
      setError(`The name can be at most ${PAT_NAME_MAX} characters.`);
      return;
    }
    if (durationValue === null) {
      setError(`The duration must be a whole number from ${PAT_DURATION_MIN} to ${PAT_DURATION_MAX}.`);
      return;
    }
    setSubmitting(true);
    try {
      const created = await onCreate({ name: trimmed, durationValue, durationUnit: unit });
      reset();
      onCreated(created);
      onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Failed to create token');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onClose={close} maxWidth="sm" fullWidth fullScreen={isPhone} aria-labelledby="create-pat-title">
      <form onSubmit={submit} noValidate>
        <DialogTitle id="create-pat-title">Create access token</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 1 }}>
            {error && <Alert severity="error">{error}</Alert>}
            <TextField
              label="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={submitting}
              required
              autoFocus
              fullWidth
              placeholder="e.g. CI pipeline, laptop CLI"
              inputProps={{ maxLength: PAT_NAME_MAX }}
              helperText={`${name.length}/${PAT_NAME_MAX}`}
            />
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                label="Duration"
                type="number"
                value={duration}
                onChange={(e) => setDuration(e.target.value)}
                disabled={submitting}
                error={durationValue === null}
                helperText={durationValue === null ? `${PAT_DURATION_MIN} to ${PAT_DURATION_MAX}` : ' '}
                inputProps={{ min: PAT_DURATION_MIN, max: PAT_DURATION_MAX, step: 1 }}
                sx={{ flex: 1 }}
              />
              <TextField
                select
                label="Unit"
                value={unit}
                onChange={(e) => setUnit(e.target.value as PatDurationUnit)}
                disabled={submitting}
                helperText=" "
                sx={{ flex: 1 }}
              >
                {UNITS.map((u) => (
                  <MenuItem key={u.value} value={u.value}>
                    {u.label}
                  </MenuItem>
                ))}
              </TextField>
            </Stack>
            {expiresAt && (
              <Typography variant="body2" color="text.secondary" data-testid="pat-expiry-preview">
                Expires on {formatDateTime(expiresAt, { timeZone })}
              </Typography>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={close} disabled={submitting}>
            Cancel
          </Button>
          <Button type="submit" variant="contained" disabled={submitting}>
            {submitting ? 'Creating…' : 'Create token'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}
