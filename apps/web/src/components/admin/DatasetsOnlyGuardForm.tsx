// The datasets-only guard of the Data Agent (#736): `dataAgent.guards.datasetsOnly`.
// On by default, as in `guardsSettingsSchema` (apps/api/src/common/schemas/settings.schema.ts).
import { Box, Button, FormControlLabel, Switch, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { DatasetsOnlyGuardSettings } from '../../types';

export const DATASETS_ONLY_DEFAULTS: DatasetsOnlyGuardSettings = { enabled: true };

export interface DatasetsOnlyGuardFormProps {
  /** undefined on an API that does not return the block (the default shows). */
  settings: DatasetsOnlyGuardSettings | undefined;
  onSave: (settings: DatasetsOnlyGuardSettings) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function DatasetsOnlyGuardForm({ settings, onSave, disabled }: DatasetsOnlyGuardFormProps) {
  const stored = settings?.enabled ?? DATASETS_ONLY_DEFAULTS.enabled;
  const [enabled, setEnabled] = useState(stored);
  const [saving, setSaving] = useState(false);

  // By value: saving the rest of the page must not undo an edit here.
  useEffect(() => setEnabled(stored), [stored]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ enabled });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box component="section" aria-labelledby="datasets-only-title">
      <Typography id="datasets-only-title" variant="h6" component="h2" gutterBottom>
        Tables the Data Agent may read
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        A query that reads anything but the datasets of the semantic model is not run, even when the database login could read it. The agent
        corrects the query once; the answer says what was not run.
      </Typography>
      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} inputProps={{ role: 'switch' }} />}
        label="Read datasets only"
        sx={{ minHeight: 44 }}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        Off, a query of the agent may read every table its login can read. Verified queries, corrected SQL in answer reviews and models with a
        dataset from a query are always checked.
      </Typography>
      <Button
        variant="contained"
        onClick={() => void handleSave()}
        disabled={disabled || enabled === stored || saving}
        aria-label="Save the datasets setting"
        sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
      >
        {saving ? 'Saving...' : 'Save Changes'}
      </Button>
    </Box>
  );
}
