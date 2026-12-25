// The competing measures guard of the Data Agent (#853): `dataAgent.guards.competingMeasures`.
// Off by default, as in `guardsSettingsSchema` (apps/api/src/common/schemas/settings.schema.ts).
import { Box, Button, FormControlLabel, Switch, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { CompetingMeasuresGuardSettings } from '../../types';

export const COMPETING_MEASURES_DEFAULTS: CompetingMeasuresGuardSettings = { enabled: false };

export interface CompetingMeasuresGuardFormProps {
  /** undefined on an API that does not return the block (the default shows). */
  settings: CompetingMeasuresGuardSettings | undefined;
  onSave: (settings: CompetingMeasuresGuardSettings) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function CompetingMeasuresGuardForm({ settings, onSave, disabled }: CompetingMeasuresGuardFormProps) {
  const stored = settings?.enabled ?? COMPETING_MEASURES_DEFAULTS.enabled;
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
    <Box component="section" aria-labelledby="competing-measures-title">
      <Typography id="competing-measures-title" variant="h6" component="h2" gutterBottom>
        Measures held by several datasets
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        When several datasets hold what a question measures and the question does not say which, the agent asks which one to use before it
        answers. A metric, a saved preference or the previous answer can decide it without a question.
      </Typography>
      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} inputProps={{ role: 'switch' }} />}
        label="Ask which dataset to use"
        sx={{ minHeight: 44 }}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        Off, the agent chooses a dataset itself. After three rounds of questions it chooses one and says so in the answer. A Deep research
        sub-question never asks: it states its choice.
      </Typography>
      <Button
        variant="contained"
        onClick={() => void handleSave()}
        disabled={disabled || enabled === stored || saving}
        aria-label="Save the measures setting"
        sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
      >
        {saving ? 'Saving...' : 'Save Changes'}
      </Button>
    </Box>
  );
}
