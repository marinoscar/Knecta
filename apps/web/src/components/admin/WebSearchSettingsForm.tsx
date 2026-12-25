// Web search in the Data Agent (#982): `features.webSearchEnabled` in the system settings.
import { Box, Button, FormControlLabel, Switch, Typography } from '@mui/material';
import { useEffect, useState } from 'react';

export interface WebSearchSettingsFormProps {
  /** The saved setting. */
  enabled: boolean;
  onSave: (enabled: boolean) => Promise<void>;
  disabled?: boolean;
}

export function WebSearchSettingsForm({ enabled: saved, onSave, disabled }: WebSearchSettingsFormProps) {
  const [enabled, setEnabled] = useState(saved);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setEnabled(saved);
  }, [saved]);

  const handleSave = async () => {
    setIsSaving(true);
    try {
      await onSave(enabled);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Box>
      <Typography variant="h6" component="h2" gutterBottom>
        Web search in the Data Agent
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        The Data Agent can search the web for outside context, such as definitions and industry benchmarks. Your data still
        comes only from your connections. Search terms go to the chat&apos;s AI provider, and only OpenAI, Azure OpenAI and
        Anthropic support it.
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        Each chat can still turn it off in its options.
      </Typography>
      <FormControlLabel
        control={
          <Switch
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={disabled}
            inputProps={{ role: 'switch' }}
          />
        }
        label="Allow web search"
        sx={{ minHeight: 44 }}
      />
      <Box sx={{ mt: 2 }}>
        <Button
          variant="contained"
          onClick={() => void handleSave()}
          disabled={disabled || enabled === saved || isSaving}
          sx={{ minHeight: 44 }}
        >
          {isSaving ? 'Saving...' : 'Save Changes'}
        </Button>
      </Box>
    </Box>
  );
}
