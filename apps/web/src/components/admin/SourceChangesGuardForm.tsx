// The Data Agent guard that follows the Ontology Doctor (epic #565, OD.17
// #585): `dataAgent.guards.sourceChanges`. It is another settings block than
// the rest of the page, so it has its own Save button. The range follows
// `guardsSettingsSchema` in apps/api/src/common/schemas/settings.schema.ts.
import { Box, Button, Card, FormControlLabel, FormHelperText, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useId, useState } from 'react';
import type { SourceChangesGuardSettings } from '../../types';

export const SOURCE_CHANGES_DEFAULTS: SourceChangesGuardSettings = { enabled: false, maxAgeHours: 48 };

const MIN_HOURS = 1;
const MAX_HOURS = 720;

/** The error to show for the age's text, or null when it is in range. */
export function maxAgeError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && n >= MIN_HOURS && n <= MAX_HOURS;
  return ok ? null : `A whole number from ${MIN_HOURS} to ${MAX_HOURS}`;
}

export interface SourceChangesGuardFormProps {
  /** undefined on an API that does not return the block (the defaults show). */
  settings: SourceChangesGuardSettings | undefined;
  onSave: (settings: SourceChangesGuardSettings) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function SourceChangesGuardForm({ settings, onSave, disabled }: SourceChangesGuardFormProps) {
  const { enabled: storedEnabled, maxAgeHours: storedAge } = { ...SOURCE_CHANGES_DEFAULTS, ...settings };
  const [enabled, setEnabled] = useState(storedEnabled);
  const [age, setAge] = useState(String(storedAge));
  const [saving, setSaving] = useState(false);
  const id = useId();

  // By value: saving the rest of the page must not undo an edit here.
  useEffect(() => {
    setEnabled(storedEnabled);
    setAge(String(storedAge));
  }, [storedEnabled, storedAge]);

  const error = maxAgeError(age);
  const hasChanges = enabled !== storedEnabled || Number(age) !== storedAge;

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ enabled, maxAgeHours: Number(age) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card variant="outlined" component="section" aria-labelledby={`${id}-title`} sx={{ mt: 4, p: { xs: 2, sm: 2.5 } }}>
      <Typography variant="h6" component="h2" id={`${id}-title`} gutterBottom>
        Answers of the Data Agent
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        When the latest check-up says that data a question needs is broken, the Data Agent says it cannot answer and why. This is off until it has been measured.
      </Typography>
      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} inputProps={{ role: 'switch' }} />}
        label="Refuse questions that need broken data"
        sx={{ minHeight: 44 }}
      />
      <Box sx={{ mt: 2 }}>
        <TextField
          label="Use a check-up for at most (hours)"
          type="number"
          value={age}
          onChange={(e) => setAge(e.target.value)}
          disabled={disabled}
          error={error !== null}
          inputProps={{ min: MIN_HOURS, max: MAX_HOURS, step: 1, 'aria-describedby': `${id}-age-help` }}
          sx={{ width: { xs: '100%', sm: 320 } }}
        />
        <FormHelperText id={`${id}-age-help`} error={error !== null} sx={{ ml: 0 }}>
          {error ?? `An older check-up is not used and nothing is refused (${MIN_HOURS} to ${MAX_HOURS})`}
        </FormHelperText>
      </Box>
      <Button
        variant="contained"
        onClick={() => void handleSave()}
        disabled={disabled || !hasChanges || error !== null || saving}
        aria-label="Save the Data Agent setting"
        sx={{ mt: 2, minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
      >
        {saving ? 'Saving...' : 'Save Changes'}
      </Button>
    </Card>
  );
}
