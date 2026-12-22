// Semantic model generation settings an administrator changes on a screen
// (SMQ.21, #484): for now the Domains section, `semanticModel.domains` in the
// system settings. Ranges and defaults follow `semanticModelDomainsSettingsSchema`
// in apps/api/src/common/schemas/settings.schema.ts, which checks them on save.
import { Box, Button, FormControlLabel, FormHelperText, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { SemanticModelDomainsSettings } from '../../types';

export const DOMAINS_DEFAULTS: SemanticModelDomainsSettings = { enabled: true, max: 12 };
export const DOMAINS_MAX_RANGE = { min: 2, max: 30 } as const;

/** The error for the "Most domains per model" text, or null when it is in range. */
export function maxDomainsError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && n >= DOMAINS_MAX_RANGE.min && n <= DOMAINS_MAX_RANGE.max;
  return ok ? null : `A whole number from ${DOMAINS_MAX_RANGE.min} to ${DOMAINS_MAX_RANGE.max}`;
}

export interface SemanticModelSettingsFormProps {
  /** `semanticModel.domains`; undefined on an API that does not return it (the defaults show). */
  domains: SemanticModelDomainsSettings | undefined;
  onSave: (domains: SemanticModelDomainsSettings) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function SemanticModelSettingsForm({ domains, onSave, disabled }: SemanticModelSettingsFormProps) {
  const current = { ...DOMAINS_DEFAULTS, ...domains };
  const [enabled, setEnabled] = useState(current.enabled);
  const [max, setMax] = useState(String(current.max));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(current.enabled);
    setMax(String(current.max));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domains]);

  const maxError = maxDomainsError(max);
  const hasChanges = enabled !== current.enabled || Number(max) !== current.max;

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ enabled, max: Number(max) });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box component="section" aria-labelledby="semantic-model-domains-heading">
      <Typography variant="h6" component="h2" id="semantic-model-domains-heading" gutterBottom>
        Domains
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        A domain is a part of the business, such as Sales or Finance, that groups the datasets that belong together. People can always edit domains by hand.
      </Typography>

      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} inputProps={{ 'aria-describedby': 'semantic-model-domains-help' }} />}
        label="Suggest domains with AI"
        sx={{ minHeight: 44 }}
      />
      <FormHelperText id="semantic-model-domains-help" sx={{ mt: 0, ml: 0 }}>
        When a model is generated, Knecta suggests a business domain for each dataset. Costs one model call per run.
      </FormHelperText>

      <TextField
        label="Most domains per model"
        type="number"
        value={max}
        onChange={(e) => setMax(e.target.value)}
        disabled={disabled}
        error={maxError !== null}
        helperText={maxError ?? 'A suggestion never holds more domains than this'}
        inputProps={{ min: DOMAINS_MAX_RANGE.min, max: DOMAINS_MAX_RANGE.max, step: 1 }}
        sx={{ mt: 3, width: { xs: '100%', sm: 280 } }}
      />

      <Box sx={{ mt: 3 }}>
        <Button variant="contained" onClick={() => void handleSave()} disabled={disabled || !hasChanges || maxError !== null || saving} sx={{ minHeight: 44 }}>
          {saving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
