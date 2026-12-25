// The period coverage guard of the Data Agent (#855): `dataAgent.guards.periodCoverage`.
// On by default, as in `guardsSettingsSchema` (apps/api/src/common/schemas/settings.schema.ts).
import { Box, Button, FormControlLabel, Switch, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { PeriodCoverageGuardSettings } from '../../types';

export const PERIOD_COVERAGE_DEFAULTS: PeriodCoverageGuardSettings = { enabled: true };

export interface PeriodCoverageGuardFormProps {
  /** undefined on an API that does not return the block (the default shows). */
  settings: PeriodCoverageGuardSettings | undefined;
  onSave: (settings: PeriodCoverageGuardSettings) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function PeriodCoverageGuardForm({ settings, onSave, disabled }: PeriodCoverageGuardFormProps) {
  const stored = settings?.enabled ?? PERIOD_COVERAGE_DEFAULTS.enabled;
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
    <Box component="section" aria-labelledby="period-coverage-title">
      <Typography id="period-coverage-title" variant="h6" component="h2" gutterBottom>
        Periods without data
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        Relative periods such as "last quarter" are counted from today (UTC). When the data has nothing, or only a part, for the period of a
        question, the answer says so and names the dates the data covers.
      </Typography>
      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} inputProps={{ role: 'switch' }} />}
        label="Check the period against the data"
        sx={{ minHeight: 44 }}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        The check changes no query and no result. Off, the period is still counted from today, but an empty result does not say why.
      </Typography>
      <Button
        variant="contained"
        onClick={() => void handleSave()}
        disabled={disabled || enabled === stored || saving}
        aria-label="Save the period setting"
        sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
      >
        {saving ? 'Saving...' : 'Save Changes'}
      </Button>
    </Box>
  );
}
