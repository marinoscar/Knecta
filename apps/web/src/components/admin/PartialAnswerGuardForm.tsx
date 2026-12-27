// Attributes without data in the Data Agent (BF.6, #1233): `dataAgent.guards.partialAnswer`.
// "Record" by default, as in `guardsSettingsSchema` (apps/api/src/common/schemas/settings.schema.ts).
import { Alert, Box, Button, FormControl, FormControlLabel, Radio, RadioGroup, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { PartialAnswerGuardSettings } from '../../types';

type Mode = PartialAnswerGuardSettings['mode'];

export const PARTIAL_ANSWER_DEFAULTS: PartialAnswerGuardSettings = { mode: 'observe' };

const MODES: Array<{ mode: Mode; label: string; text: string }> = [
  { mode: 'off', label: 'Off', text: 'Answers stay as they are, and nothing is recorded.' },
  { mode: 'observe', label: 'Record only', text: 'Answers stay as they are. After an answer, Knecta records which attributes had no data.' },
  {
    mode: 'on',
    label: 'Answer the rest (not measured)',
    text: 'The agent answers without an extra column or filter that has no data, and says first what it left out. It refuses when the main thing asked has no data, or when it cannot name what is missing.',
  },
];

export interface PartialAnswerGuardFormProps {
  /** undefined on an API that does not return the block (the default shows). */
  settings: PartialAnswerGuardSettings | undefined;
  onSave: (settings: PartialAnswerGuardSettings) => Promise<void>;
  /** Without `system_settings:write`, or while a save is in flight. */
  disabled?: boolean;
}

export function PartialAnswerGuardForm({ settings, onSave, disabled }: PartialAnswerGuardFormProps) {
  const stored = settings?.mode ?? PARTIAL_ANSWER_DEFAULTS.mode;
  const [mode, setMode] = useState<Mode>(stored);
  const [saving, setSaving] = useState(false);

  // By value: saving the rest of the page must not undo an edit here.
  useEffect(() => setMode(stored), [stored]);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({ mode });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Box component="section" aria-labelledby="partial-answer-title">
      <Typography id="partial-answer-title" variant="h6" component="h2" gutterBottom>
        Attributes without data
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2, maxWidth: '80ch' }}>
        A question can need an attribute that the business model defines and that has no data yet, such as the risk level of a supplier. This
        setting is for Standard answers. Deep research has its own report of what it could not answer.
      </Typography>
      <FormControl disabled={disabled} sx={{ display: 'flex' }}>
        <RadioGroup
          aria-labelledby="partial-answer-title"
          name="partial-answer-mode"
          value={mode}
          onChange={(e) => setMode(e.target.value as Mode)}
          sx={{ gap: 1, mb: 2 }}
        >
          {MODES.map((m) => (
            <Box key={m.mode}>
              <FormControlLabel
                value={m.mode}
                control={<Radio inputProps={{ 'aria-describedby': `partial-answer-${m.mode}` }} />}
                label={m.label}
                sx={{ minHeight: 44 }}
              />
              <Typography id={`partial-answer-${m.mode}`} variant="body2" color="text.secondary" sx={{ pl: 4, maxWidth: '80ch' }}>
                {m.text}
              </Typography>
            </Box>
          ))}
        </RadioGroup>
      </FormControl>
      {mode === 'on' && (
        <Alert severity="warning" sx={{ mb: 2, maxWidth: '80ch' }}>
          "Answer the rest" is not measured: no benchmark has shown that answers stay as good with it. It changes what the models are asked, for
          every question. Try it with your own questions first. Going back to "Record only" takes effect with the next question.
        </Alert>
      )}
      <Button
        variant="contained"
        onClick={() => void handleSave()}
        disabled={disabled || mode === stored || saving}
        aria-label="Save the setting for attributes without data"
        sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
      >
        {saving ? 'Saving...' : 'Save Changes'}
      </Button>
    </Box>
  );
}
