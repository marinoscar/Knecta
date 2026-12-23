// Semantic model generation settings an administrator changes on a screen
// (SMQ.21, #484): `semanticModel.domains` and `semanticModel.crossSource`
// (SMC.10, #645) in the system settings. Ranges and defaults follow
// `semanticModelDomainsSettingsSchema` and `semanticModelCrossSourceSettingsSchema`
// in apps/api/src/common/schemas/settings.schema.ts, which checks them on save.
import { Box, Button, FormControlLabel, FormHelperText, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { SemanticModelCrossSourceSettings, SemanticModelDomainsSettings } from '../../types';

export const DOMAINS_DEFAULTS: SemanticModelDomainsSettings = { enabled: true, max: 12 };
export const DOMAINS_MAX_RANGE = { min: 2, max: 30 } as const;

export const CROSS_SOURCE_DEFAULTS: SemanticModelCrossSourceSettings = { enabled: true, sampleKeys: 5000, maxCandidates: 40 };
export const SAMPLE_KEYS_RANGE = { min: 100, max: 100000 } as const;
export const MAX_CANDIDATES_RANGE = { min: 0, max: 200 } as const;

/** The error for a number's text, or null when it is a whole number in the range. */
function wholeNumberError(text: string, { min, max }: { min: number; max: number }): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && n >= min && n <= max;
  return ok ? null : `A whole number from ${min} to ${max}`;
}

/** The error for the "Most domains per model" text, or null when it is in range. */
export const maxDomainsError = (text: string) => wholeNumberError(text, DOMAINS_MAX_RANGE);
/** The error for the "Most distinct key values read per check" text, or null when it is in range. */
export const sampleKeysError = (text: string) => wholeNumberError(text, SAMPLE_KEYS_RANGE);
/** The error for the "Most pairs checked per run" text, or null when it is in range. */
export const maxCandidatesError = (text: string) => wholeNumberError(text, MAX_CANDIDATES_RANGE);

/** What a save sends: only the blocks that changed, and of `crossSource` only the keys that changed. */
export interface SemanticModelSettingsChanges {
  domains?: SemanticModelDomainsSettings;
  crossSource?: Partial<SemanticModelCrossSourceSettings>;
}

export interface SemanticModelSettingsFormProps {
  /** `semanticModel.domains`; undefined on an API that does not return it (the defaults show). */
  domains: SemanticModelDomainsSettings | undefined;
  /** `semanticModel.crossSource`; undefined on an API that does not return it (the defaults show). */
  crossSource?: SemanticModelCrossSourceSettings;
  onSave: (changes: SemanticModelSettingsChanges) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function SemanticModelSettingsForm({ domains, crossSource, onSave, disabled }: SemanticModelSettingsFormProps) {
  const current = { ...DOMAINS_DEFAULTS, ...domains };
  const [enabled, setEnabled] = useState(current.enabled);
  const [max, setMax] = useState(String(current.max));
  const currentCross = { ...CROSS_SOURCE_DEFAULTS, ...crossSource };
  const [crossEnabled, setCrossEnabled] = useState(currentCross.enabled);
  const [sampleKeys, setSampleKeys] = useState(String(currentCross.sampleKeys));
  const [maxCandidates, setMaxCandidates] = useState(String(currentCross.maxCandidates));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setEnabled(current.enabled);
    setMax(String(current.max));
    setCrossEnabled(currentCross.enabled);
    setSampleKeys(String(currentCross.sampleKeys));
    setMaxCandidates(String(currentCross.maxCandidates));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [domains, crossSource]);

  const maxError = maxDomainsError(max);
  const sampleError = sampleKeysError(sampleKeys);
  const candidatesError = maxCandidatesError(maxCandidates);
  const invalid = maxError !== null || sampleError !== null || candidatesError !== null;

  const domainsChanged = enabled !== current.enabled || Number(max) !== current.max;
  const crossChanges: Partial<SemanticModelCrossSourceSettings> = {
    ...(crossEnabled !== currentCross.enabled && { enabled: crossEnabled }),
    ...(Number(sampleKeys) !== currentCross.sampleKeys && { sampleKeys: Number(sampleKeys) }),
    ...(Number(maxCandidates) !== currentCross.maxCandidates && { maxCandidates: Number(maxCandidates) }),
  };
  const crossChanged = Object.keys(crossChanges).length > 0;

  const switchCross = (on: boolean) => {
    setCrossEnabled(on);
    // Off disables the field: a value out of range there could not be corrected and would block the save.
    if (!on && candidatesError !== null) setMaxCandidates(String(currentCross.maxCandidates));
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        ...(domainsChanged && { domains: { enabled, max: Number(max) } }),
        ...(crossChanged && { crossSource: crossChanges }),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box>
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
      </Box>

      <Box component="section" aria-labelledby="semantic-model-cross-source-heading" sx={{ mt: 4 }}>
        <Typography variant="h6" component="h2" id="semantic-model-cross-source-heading" gutterBottom>
          Relationships between connections
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          For a model that reads tables from several connections.
        </Typography>

        <FormControlLabel
          control={<Switch checked={crossEnabled} onChange={(e) => switchCross(e.target.checked)} disabled={disabled} inputProps={{ 'aria-describedby': 'semantic-model-cross-source-help' }} />}
          label="Find relationships between connections"
          sx={{ minHeight: 44 }}
        />
        <FormHelperText id="semantic-model-cross-source-help" sx={{ mt: 0, ml: 0 }}>
          Knecta compares sampled key values of two connections in memory and stores none of them. Off: a new run looks for none; checking an existing one again still works.
        </FormHelperText>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, mt: 3 }}>
          <TextField
            label="Most distinct key values read per check"
            type="number"
            value={sampleKeys}
            onChange={(e) => setSampleKeys(e.target.value)}
            // Not tied to the switch: checking an existing relationship again reads keys too.
            disabled={disabled}
            error={sampleError !== null}
            helperText={sampleError ?? 'Also used when a relationship is checked again (100 to 100000)'}
            inputProps={{ ...SAMPLE_KEYS_RANGE, step: 1 }}
            sx={{ width: { xs: '100%', sm: 360 } }}
          />
          <TextField
            label="Most pairs checked per run"
            type="number"
            value={maxCandidates}
            onChange={(e) => setMaxCandidates(e.target.value)}
            disabled={disabled || !crossEnabled}
            error={candidatesError !== null}
            helperText={candidatesError ?? '0 means none (0 to 200)'}
            inputProps={{ ...MAX_CANDIDATES_RANGE, step: 1 }}
            sx={{ width: { xs: '100%', sm: 360 } }}
          />
        </Box>
      </Box>

      <Box sx={{ mt: 3 }}>
        <Button variant="contained" onClick={() => void handleSave()} disabled={disabled || !(domainsChanged || crossChanged) || invalid || saving} sx={{ minHeight: 44 }}>
          {saving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
