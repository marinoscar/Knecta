// Diagnostics (epic #514): `dataAgent.diagnostics` in the system settings.
// The switch turns the diagnostics downloads on or off (DIAG.3); the days say
// how long model traces are kept (DIAG.5). Ranges and defaults follow
// `settings.schema.ts` in apps/api/src/common/schemas, which also checks them on save.
import { Box, Button, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { DiagnosticsSettings } from '../../types';

export const DIAGNOSTICS_DEFAULTS: DiagnosticsSettings = { enabled: true, retentionDays: 90 };

export const RETENTION_HELP =
  '0 keeps everything. Otherwise 7 to 3650. Older traces are deleted daily; the answer, its checks and SQL are kept.';

/** The error for the retention days, or null: 0 (keep everything) or 7-3650. */
export function retentionDaysError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 7 && n <= 3650));
  return ok ? null : '0 to keep everything, or a whole number from 7 to 3650';
}

export interface DiagnosticsSettingsFormProps {
  settings: Partial<DiagnosticsSettings> | undefined;
  onSave: (value: DiagnosticsSettings) => Promise<void>;
  disabled?: boolean;
}

export function DiagnosticsSettingsForm({ settings, onSave, disabled }: DiagnosticsSettingsFormProps) {
  const current: DiagnosticsSettings = { ...DIAGNOSTICS_DEFAULTS, ...settings };
  const [enabled, setEnabled] = useState(current.enabled);
  const [daysText, setDaysText] = useState(String(current.retentionDays));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setEnabled(current.enabled);
    setDaysText(String(current.retentionDays));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const daysErr = retentionDaysError(daysText);
  const next: DiagnosticsSettings = { enabled, retentionDays: Number(daysText) };
  const hasChanges = next.enabled !== current.enabled || next.retentionDays !== current.retentionDays;

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(next);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Box component="section" aria-labelledby="diagnostics-settings-title">
      <Typography id="diagnostics-settings-title" variant="h6" component="h2" gutterBottom>
        Diagnostics
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        A diagnostics file says what an answer used and what happened while the Data Agent worked on it. People
        download it from their own chats; administrators find and export answers in Administration, Diagnostics.
      </Typography>

      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} />}
        label="Diagnostics downloads"
        sx={{ minHeight: 44 }}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Off, nobody can download diagnostics. What each answer records does not change.
      </Typography>

      <TextField
        label="Keep model traces for (days)"
        type="number"
        value={daysText}
        onChange={(e) => setDaysText(e.target.value)}
        disabled={disabled}
        error={daysErr !== null}
        helperText={daysErr ?? RETENTION_HELP}
        inputProps={{ min: 0, max: 3650, step: 1 }}
        sx={{ width: { xs: '100%', sm: 360 } }}
      />

      <Box sx={{ mt: 3 }}>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={disabled || !hasChanges || daysErr !== null || isSaving}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          {isSaving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
