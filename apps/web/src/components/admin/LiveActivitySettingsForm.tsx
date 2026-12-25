// Live activity (DA5.1 #471, DA5.2 #472): `dataAgent.activity` and
// `dataAgent.llm` in the system settings. The switch shows what the agent is
// doing on the activity line; the slow-call warning, the reasoning summary and
// the limits of one model call (time, blank output: #846, and output tokens: #845) tune it. Ranges and defaults follow
// `activitySettingsSchema` and `dataAgentLlmSettingsSchema` in
// apps/api/src/common/schemas/settings.schema.ts, which also checks them on save.
import { Alert, Box, Button, FormControlLabel, Switch, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import type { ActivitySettings, DataAgentLlmSettings } from '../../types';

export const ACTIVITY_DEFAULTS: ActivitySettings = { enabled: true, slowCallSeconds: 30, reasoningSummary: { enabled: false } };
export const LLM_DEFAULTS: DataAgentLlmSettings = { callTimeoutSeconds: 120, callMaxSeconds: 300, degenerateOutputChars: 4000, maxOutputTokens: 16000 };

export interface LiveActivityValue {
  activity: ActivitySettings;
  llm: DataAgentLlmSettings;
}

/** The error for the slow-call seconds, or null when it is in range (5-600). */
export function slowCallError(text: string): string | null {
  const n = Number(text);
  return text.trim() !== '' && Number.isInteger(n) && n >= 5 && n <= 600 ? null : 'A whole number from 5 to 600';
}

/** The error for the call time limit, or null: 0 (no limit) or 10-1800. */
export function callTimeoutError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 10 && n <= 1800));
  return ok ? null : '0 for no limit, or a whole number from 10 to 1800';
}

/** The error for the time limit of the whole reply, or null: 0 (no limit) or 30-3600. */
export function callMaxError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 30 && n <= 3600));
  return ok ? null : '0 for no limit, or a whole number from 30 to 3600';
}

/** The error for the blank characters in a row, or null: 0 (not checked) or 500-100,000. */
export function degenerateOutputError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 500 && n <= 100000));
  return ok ? null : '0 for no limit, or a whole number from 500 to 100,000';
}

/** The error for the output token limit, or null: 0 (no limit) or 1,000-128,000. */
export function maxOutputTokensError(text: string): string | null {
  const n = Number(text);
  const ok = text.trim() !== '' && Number.isInteger(n) && (n === 0 || (n >= 1000 && n <= 128000));
  return ok ? null : '0 for no limit, or a whole number from 1,000 to 128,000';
}

export interface LiveActivitySettingsFormProps {
  activity: Partial<ActivitySettings> | undefined;
  llm: Partial<DataAgentLlmSettings> | undefined;
  onSave: (value: LiveActivityValue) => Promise<void>;
  disabled?: boolean;
}

export function LiveActivitySettingsForm({ activity, llm, onSave, disabled }: LiveActivitySettingsFormProps) {
  const current: LiveActivityValue = {
    activity: {
      ...ACTIVITY_DEFAULTS,
      ...activity,
      reasoningSummary: { ...ACTIVITY_DEFAULTS.reasoningSummary, ...activity?.reasoningSummary },
    },
    llm: { ...LLM_DEFAULTS, ...llm },
  };
  const [enabled, setEnabled] = useState(current.activity.enabled);
  const [summary, setSummary] = useState(current.activity.reasoningSummary.enabled);
  const [slowText, setSlowText] = useState(String(current.activity.slowCallSeconds));
  const [timeoutText, setTimeoutText] = useState(String(current.llm.callTimeoutSeconds));
  const [maxText, setMaxText] = useState(String(current.llm.callMaxSeconds));
  const [blankText, setBlankText] = useState(String(current.llm.degenerateOutputChars));
  const [tokensText, setTokensText] = useState(String(current.llm.maxOutputTokens));
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setEnabled(current.activity.enabled);
    setSummary(current.activity.reasoningSummary.enabled);
    setSlowText(String(current.activity.slowCallSeconds));
    setTimeoutText(String(current.llm.callTimeoutSeconds));
    setMaxText(String(current.llm.callMaxSeconds));
    setBlankText(String(current.llm.degenerateOutputChars));
    setTokensText(String(current.llm.maxOutputTokens));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activity, llm]);

  const slowErr = slowCallError(slowText);
  const timeoutErr = callTimeoutError(timeoutText);
  const maxErr = callMaxError(maxText);
  const blankErr = degenerateOutputError(blankText);
  const tokensErr = maxOutputTokensError(tokensText);
  const next: LiveActivityValue = {
    activity: { enabled, slowCallSeconds: Number(slowText), reasoningSummary: { enabled: summary } },
    llm: {
      callTimeoutSeconds: Number(timeoutText),
      callMaxSeconds: Number(maxText),
      degenerateOutputChars: Number(blankText),
      maxOutputTokens: Number(tokensText),
    },
  };
  const hasChanges =
    next.activity.enabled !== current.activity.enabled ||
    next.activity.slowCallSeconds !== current.activity.slowCallSeconds ||
    next.activity.reasoningSummary.enabled !== current.activity.reasoningSummary.enabled ||
    next.llm.callTimeoutSeconds !== current.llm.callTimeoutSeconds ||
    next.llm.callMaxSeconds !== current.llm.callMaxSeconds ||
    next.llm.degenerateOutputChars !== current.llm.degenerateOutputChars ||
    next.llm.maxOutputTokens !== current.llm.maxOutputTokens;

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(next);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Box component="section" aria-labelledby="live-activity-title">
      <Typography id="live-activity-title" variant="h6" component="h2" gutterBottom>
        Live activity
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        While the Data Agent works, one line under the question says what it is doing: what it found, when it asked the
        model, what the model decided, and when a call is slow. People can open the line for the full log.
      </Typography>

      <FormControlLabel
        control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} disabled={disabled} />}
        label="Show what the agent is doing"
        sx={{ minHeight: 44 }}
      />
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Off, the line shows only the steps, as before.
      </Typography>

      <FormControlLabel
        control={<Switch checked={summary} onChange={(e) => setSummary(e.target.checked)} disabled={disabled} />}
        label="Ask the model for a reasoning summary"
        sx={{ minHeight: 44 }}
      />
      <Alert severity="info" sx={{ mb: 2 }}>
        The summary shows on the line and in the traces. It costs more tokens, its cost and speed have not been
        measured, and only some providers offer it.
      </Alert>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
        <TextField
          label="Warn when a model call is slow after (s)"
          type="number"
          value={slowText}
          onChange={(e) => setSlowText(e.target.value)}
          disabled={disabled || !enabled}
          error={slowErr !== null}
          helperText={slowErr ?? 'The line turns amber and offers Stop (5 to 600)'}
          inputProps={{ min: 5, max: 600, step: 1 }}
          fullWidth
        />
        <TextField
          label="Model call time limit (s)"
          type="number"
          value={timeoutText}
          onChange={(e) => setTimeoutText(e.target.value)}
          disabled={disabled}
          error={timeoutErr !== null}
          helperText={timeoutErr ?? 'A call that sends nothing for this long is tried again, then the answer stops (0 = no limit, else 10 to 1800)'}
          inputProps={{ min: 0, max: 1800, step: 1 }}
          fullWidth
        />
        <TextField
          label="Total time limit of a model call (s)"
          type="number"
          value={maxText}
          onChange={(e) => setMaxText(e.target.value)}
          disabled={disabled}
          error={maxErr !== null}
          helperText={maxErr ?? 'Also stops a call that keeps sending text (0 = no limit, else 30 to 3600)'}
          inputProps={{ min: 0, max: 3600, step: 1 }}
          fullWidth
        />
        <TextField
          label="Blank characters before a call is stopped"
          type="number"
          value={blankText}
          onChange={(e) => setBlankText(e.target.value)}
          disabled={disabled}
          error={blankErr !== null}
          helperText={blankErr ?? 'A reply with this many spaces and line breaks in a row is stuck (0 = no limit, else 500 to 100,000)'}
          inputProps={{ min: 0, max: 100000, step: 1 }}
          fullWidth
        />
        <TextField
          label="Maximum output tokens per model call"
          type="number"
          value={tokensText}
          onChange={(e) => setTokensText(e.target.value)}
          disabled={disabled}
          error={tokensErr !== null}
          helperText={tokensErr ?? 'A call stops writing here; reasoning counts too (0 = no limit, else 1,000 to 128,000)'}
          inputProps={{ min: 0, max: 128000, step: 1 }}
          fullWidth
        />
      </Box>

      <Box sx={{ mt: 3 }}>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={disabled || !hasChanges || slowErr !== null || timeoutErr !== null || maxErr !== null || blankErr !== null || tokensErr !== null || isSaving}
          sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
        >
          {isSaving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
