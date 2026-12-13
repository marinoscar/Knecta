// Administration → AI clients → Access: the `mcp` block of the system
// settings (contract §3). The switches save at once; the allowlist and the two
// numbers save with their own button. Without `system_settings:write` every
// control is disabled.
import {
  Autocomplete,
  Box,
  Button,
  Chip,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';

import { DEFAULT_MCP_SETTINGS, type McpSystemSettings } from '../../types/oauth';

/** Below Claude's 240 s tool limit (contract §10.6). */
export const ASK_TIMEOUT_MAX = 220;

type SwitchKey = 'enabled' | 'allowDynamicRegistration' | 'acceptClientMetadataDocuments';

const SWITCHES: Array<{ key: SwitchKey; label: string; description: string }> = [
  {
    key: 'enabled',
    label: 'MCP enabled',
    description: 'Off: AI apps cannot connect, and connected apps stop working until it is on again.',
  },
  {
    key: 'allowDynamicRegistration',
    label: 'Allow dynamic registration',
    description: 'Apps such as ChatGPT and Claude register themselves the first time someone connects them.',
  },
  {
    key: 'acceptClientMetadataDocuments',
    label: 'Accept client metadata documents',
    description: 'Apps may identify themselves with an https address that describes them.',
  },
];

/** The stored block with the defaults filled in (rows saved before MCP have none). */
export function effectiveMcpSettings(stored: Partial<McpSystemSettings> | undefined): McpSystemSettings {
  return { ...DEFAULT_MCP_SETTINGS, ...(stored ?? {}) };
}

/** A host as an admin may type it: lowercased, without a scheme or path. */
export function normaliseHost(value: string): string | null {
  const v = value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  return /^[a-z0-9*]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d+)?$/.test(v) ? v : null;
}

export interface McpAccessSettingsProps {
  settings: McpSystemSettings;
  disabled: boolean;
  onSave: (next: McpSystemSettings) => Promise<void>;
}

export function McpAccessSettings({ settings, disabled, onSave }: McpAccessSettingsProps) {
  const [hosts, setHosts] = useState<string[]>(settings.redirectHostAllowlist);
  const [idle, setIdle] = useState(String(settings.sessionIdleMinutes));
  const [timeout, setTimeoutValue] = useState(String(settings.askQuestionTimeoutSeconds));
  const [hostInput, setHostInput] = useState('');

  useEffect(() => {
    setHosts(settings.redirectHostAllowlist);
    setIdle(String(settings.sessionIdleMinutes));
    setTimeoutValue(String(settings.askQuestionTimeoutSeconds));
  }, [settings]);

  const idleNum = Number(idle);
  const timeoutNum = Number(timeout);
  const idleError = !Number.isInteger(idleNum) || idleNum < 1 || idleNum > 1440 ? 'Between 1 and 1440 minutes.' : null;
  const timeoutError = !Number.isInteger(timeoutNum) || timeoutNum < 10 || timeoutNum > ASK_TIMEOUT_MAX ? `Between 10 and ${ASK_TIMEOUT_MAX} seconds.` : null;
  const changed =
    JSON.stringify(hosts) !== JSON.stringify(settings.redirectHostAllowlist) ||
    idleNum !== settings.sessionIdleMinutes ||
    timeoutNum !== settings.askQuestionTimeoutSeconds;

  const addHosts = (values: string[]) => {
    const out: string[] = [];
    for (const v of values) {
      const h = normaliseHost(v);
      if (h && !out.includes(h)) out.push(h);
    }
    setHosts(out);
  };

  return (
    <Stack spacing={2.5}>
      <Stack spacing={1}>
        {SWITCHES.map((s) => (
          <Box key={s.key}>
            <FormControlLabel
              sx={{ alignItems: 'flex-start', mr: 0 }}
              control={
                <Switch
                  checked={settings[s.key]}
                  disabled={disabled}
                  onChange={(e) => onSave({ ...settings, [s.key]: e.target.checked })}
                  inputProps={{ 'aria-describedby': `mcp-${s.key}-desc` }}
                />
              }
              label={
                <Box sx={{ pt: 0.75 }}>
                  <Typography component="span" sx={{ display: 'block', fontWeight: 500 }}>
                    {s.label}
                  </Typography>
                  <Typography id={`mcp-${s.key}-desc`} component="span" variant="body2" color="text.secondary" sx={{ display: 'block' }}>
                    {s.description}
                  </Typography>
                </Box>
              }
            />
          </Box>
        ))}
      </Stack>

      <Autocomplete
        multiple
        freeSolo
        options={[] as string[]}
        value={hosts}
        inputValue={hostInput}
        onInputChange={(_, v) => setHostInput(v)}
        onChange={(_, values) => addHosts(values as string[])}
        disabled={disabled}
        renderTags={(value, getTagProps) =>
          value.map((option, index) => {
            const { key, ...tagProps } = getTagProps({ index });
            return <Chip key={key} size="small" label={option} {...tagProps} />;
          })
        }
        renderInput={(params) => (
          <TextField
            {...params}
            label="Redirect host allowlist"
            placeholder={hosts.length === 0 ? 'Any https host' : 'Add a host'}
            helperText="Hosts that registered apps may return to, such as chatgpt.com. Empty: any https host. Press Enter after each."
          />
        )}
      />

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
        <TextField
          label="Session idle timeout (minutes)"
          type="number"
          value={idle}
          onChange={(e) => setIdle(e.target.value)}
          disabled={disabled}
          error={idleError !== null}
          helperText={idleError ?? 'An unused MCP session closes after this.'}
          inputProps={{ min: 1, max: 1440 }}
          fullWidth
        />
        <TextField
          label="Ask-question timeout (seconds)"
          type="number"
          value={timeout}
          onChange={(e) => setTimeoutValue(e.target.value)}
          disabled={disabled}
          error={timeoutError !== null}
          helperText={timeoutError ?? 'After this, ask_question returns a partial answer.'}
          inputProps={{ min: 10, max: ASK_TIMEOUT_MAX }}
          fullWidth
        />
      </Stack>

      <Box>
        <Button
          variant="contained"
          disabled={disabled || !changed || idleError !== null || timeoutError !== null}
          onClick={() =>
            onSave({ ...settings, redirectHostAllowlist: hosts, sessionIdleMinutes: idleNum, askQuestionTimeoutSeconds: timeoutNum })
          }
        >
          Save
        </Button>
      </Box>
    </Stack>
  );
}
