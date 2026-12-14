// The value index switch and limits (DA2.14): `dataAgent.valueIndex` in the
// system settings. Turning it off deletes every stored value, so the save
// asks for confirmation first.
import { Box, Button, FormControlLabel, Stack, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { ValueIndexSettings } from '../../types';
import { useConfirm } from '../../ui';

export const VALUE_INDEX_DEFAULTS: ValueIndexSettings = {
  enabled: true,
  maxValuesPerField: 1000,
  maxFieldsPerOntology: 200,
  denyPatterns: [],
};

export interface ValueIndexSettingsFormProps {
  settings: ValueIndexSettings | undefined;
  onSave: (valueIndex: ValueIndexSettings) => Promise<void>;
  disabled?: boolean;
}

function patternsToText(patterns: string[]): string {
  return patterns.join('\n');
}

function textToPatterns(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
}

/** The first pattern that is not a valid regular expression, or null. */
export function invalidPattern(patterns: string[]): string | null {
  for (const p of patterns) {
    try {
      new RegExp(p, 'i');
    } catch {
      return p;
    }
  }
  return null;
}

export function ValueIndexSettingsForm({ settings, onSave, disabled }: ValueIndexSettingsFormProps) {
  const current = { ...VALUE_INDEX_DEFAULTS, ...settings };
  const confirm = useConfirm();
  const [enabled, setEnabled] = useState(current.enabled);
  const [maxValues, setMaxValues] = useState(String(current.maxValuesPerField));
  const [maxFields, setMaxFields] = useState(String(current.maxFieldsPerOntology));
  const [patterns, setPatterns] = useState(patternsToText(current.denyPatterns));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setEnabled(current.enabled);
    setMaxValues(String(current.maxValuesPerField));
    setMaxFields(String(current.maxFieldsPerOntology));
    setPatterns(patternsToText(current.denyPatterns));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings]);

  const maxValuesNum = Number(maxValues);
  const maxFieldsNum = Number(maxFields);
  const maxValuesError = !Number.isInteger(maxValuesNum) || maxValuesNum < 1 || maxValuesNum > 10000;
  const maxFieldsError = !Number.isInteger(maxFieldsNum) || maxFieldsNum < 1 || maxFieldsNum > 2000;
  const patternList = textToPatterns(patterns);
  const badPattern = invalidPattern(patternList);

  const next: ValueIndexSettings = {
    enabled,
    maxValuesPerField: maxValuesNum,
    maxFieldsPerOntology: maxFieldsNum,
    denyPatterns: patternList,
  };
  const hasChanges =
    enabled !== current.enabled ||
    maxValuesNum !== current.maxValuesPerField ||
    maxFieldsNum !== current.maxFieldsPerOntology ||
    patternsToText(patternList) !== patternsToText(current.denyPatterns);
  const invalid = maxValuesError || maxFieldsError || badPattern !== null;

  const handleSave = async () => {
    if (current.enabled && !enabled) {
      const ok = await confirm({
        title: 'Switch the value index off?',
        body: 'Every stored column value of every ontology is deleted, and the Data Agent stops matching filter terms to stored values. Switching it on again needs a refresh of each ontology.',
        confirmLabel: 'Switch off and delete',
        destructive: true,
      });
      if (!ok) return;
    }
    setIsSaving(true);
    try {
      await onSave(next);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Box>
      <Typography variant="h6" gutterBottom>
        Value index
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        The Data Agent stores the distinct values of low-cardinality text columns, so a filter such as "California" uses the
        value the column holds ("CA"). Values are copied from the warehouse into Knecta, readable only through the
        ontology's permissions, and never logged; LLM traces contain the prompts that list them.
      </Typography>

      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} />}
        label="Index column values"
      />

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mt: 2 }}>
        <TextField
          label="Most values per field"
          type="number"
          value={maxValues}
          onChange={(e) => setMaxValues(e.target.value)}
          disabled={disabled || !enabled}
          error={maxValuesError}
          helperText={maxValuesError ? 'A whole number from 1 to 10000' : 'Fields with more distinct values are skipped'}
          fullWidth
        />
        <TextField
          label="Most fields per ontology"
          type="number"
          value={maxFields}
          onChange={(e) => setMaxFields(e.target.value)}
          disabled={disabled || !enabled}
          error={maxFieldsError}
          helperText={maxFieldsError ? 'A whole number from 1 to 2000' : 'Lowest distinct counts first'}
          fullWidth
        />
      </Stack>

      <TextField
        label="Never index fields whose name matches"
        value={patterns}
        onChange={(e) => setPatterns(e.target.value)}
        disabled={disabled || !enabled}
        error={badPattern !== null}
        helperText={
          badPattern !== null
            ? `Not a valid regular expression: ${badPattern}`
            : 'One case-insensitive regular expression per line (contact details, credentials, names of people)'
        }
        multiline
        minRows={4}
        fullWidth
        sx={{ mt: 2 }}
        inputProps={{ style: { fontFamily: 'monospace' } }}
      />

      <Box sx={{ mt: 3 }}>
        <Button variant="contained" onClick={() => void handleSave()} disabled={disabled || !hasChanges || invalid || isSaving}>
          {isSaving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
