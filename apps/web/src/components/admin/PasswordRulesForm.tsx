// The password rules (mock 10): system settings `auth.password`. They apply to
// every new password; existing passwords keep working.
import { Box, Button, FormControlLabel, Stack, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';

import { PASSWORD_POLICY_BOUNDS, PASSWORD_POLICY_DEFAULTS, type PasswordPolicySettings } from '../../types/account-security';

export interface PasswordRulesFormProps {
  settings: Partial<PasswordPolicySettings> | undefined;
  onSave: (password: PasswordPolicySettings) => Promise<void>;
  disabled?: boolean;
}

type NumberKey = 'minLength' | 'lockoutThreshold' | 'lockoutMinutes';

const FIELDS: Array<{ key: NumberKey; label: string }> = [
  { key: 'minLength', label: 'Minimum length (characters)' },
  { key: 'lockoutThreshold', label: 'Lock after failed attempts' },
  { key: 'lockoutMinutes', label: 'Lock duration (minutes)' },
];

function inRange(key: NumberKey, value: string): boolean {
  const n = Number(value);
  const { min, max } = PASSWORD_POLICY_BOUNDS[key];
  return value.trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
}

export function PasswordRulesForm({ settings, onSave, disabled }: PasswordRulesFormProps) {
  const current: PasswordPolicySettings = { ...PASSWORD_POLICY_DEFAULTS, ...settings };
  const [values, setValues] = useState<Record<NumberKey, string>>({
    minLength: String(current.minLength),
    lockoutThreshold: String(current.lockoutThreshold),
    lockoutMinutes: String(current.lockoutMinutes),
  });
  const [blockCommon, setBlockCommon] = useState(current.blockCommon);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setValues({
      minLength: String(current.minLength),
      lockoutThreshold: String(current.lockoutThreshold),
      lockoutMinutes: String(current.lockoutMinutes),
    });
    setBlockCommon(current.blockCommon);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const invalid = FIELDS.some((f) => !inRange(f.key, values[f.key]));
  const changed = FIELDS.some((f) => Number(values[f.key]) !== current[f.key]) || blockCommon !== current.blockCommon;

  const save = async () => {
    setSaving(true);
    try {
      await onSave({
        minLength: Number(values.minLength),
        blockCommon,
        lockoutThreshold: Number(values.lockoutThreshold),
        lockoutMinutes: Number(values.lockoutMinutes),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2, mt: 1 }}>
        {FIELDS.map(({ key, label }) => {
          const { min, max } = PASSWORD_POLICY_BOUNDS[key];
          const bad = !inRange(key, values[key]);
          return (
            <TextField
              key={key}
              label={label}
              type="number"
              value={values[key]}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
              disabled={disabled}
              error={bad}
              helperText={bad ? `A whole number from ${min} to ${max}` : undefined}
              inputProps={{ min, max, step: 1 }}
              fullWidth
            />
          );
        })}
      </Box>
      <FormControlLabel
        sx={{ alignItems: 'flex-start', ml: 0, mt: 2 }}
        control={<Switch checked={blockCommon} onChange={(e) => setBlockCommon(e.target.checked)} disabled={disabled} sx={{ mt: -0.5 }} />}
        label={
          <Box>
            <Typography sx={{ fontWeight: 600 }}>Refuse commonly used passwords</Typography>
            <Typography variant="body2" color="text.secondary">
              Checked against a built-in list. No password leaves the server.
            </Typography>
          </Box>
        }
      />
      <Stack direction="row" sx={{ mt: 2 }}>
        <Button variant="contained" onClick={() => void save()} disabled={disabled || saving || invalid || !changed} sx={{ minHeight: 44 }}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </Stack>
    </Box>
  );
}
