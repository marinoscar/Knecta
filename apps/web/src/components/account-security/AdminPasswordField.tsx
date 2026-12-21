// The password an administrator sets for someone else (mocks 08 and 09): typed,
// or filled by Generate (the server's random source), shown in clear so it can
// be handed over, with a copy button, the strength bar and the live checklist.
// The value belongs to the dialog that renders this field and dies with it.
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import { Box, Button, IconButton, InputAdornment, TextField, Tooltip, Typography } from '@mui/material';
import { useState } from 'react';

import { generatePassword } from '../../services/adminAuth';
import type { PasswordPolicyFailure } from '../../types/account-security';
import { PasswordChecklist, StrengthBar } from './PasswordChecklist';
import { passwordChecks } from './passwordChecks';

export interface AdminPasswordFieldProps {
  value: string;
  onChange: (value: string) => void;
  minLength: number;
  /** The user's email: a password equal to it is refused. */
  email?: string;
  /** What the server said about this exact value (a 400 `PASSWORD_POLICY`). */
  serverFailures?: PasswordPolicyFailure[];
  disabled?: boolean;
}

export function AdminPasswordField({ value, onChange, minLength, email, serverFailures, disabled }: AdminPasswordFieldProps) {
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const generate = async () => {
    setGenerating(true);
    setGenerateError(null);
    try {
      onChange(await generatePassword());
      setCopied(false);
    } catch {
      setGenerateError("Couldn't generate a password. Type one instead.");
    } finally {
      setGenerating(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Box>
      <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'flex-start', flexDirection: { xs: 'column', sm: 'row' } }}>
        <TextField
          label="Password"
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
            setCopied(false);
          }}
          disabled={disabled}
          fullWidth
          // Shown in clear on purpose: the administrator hands it over. Browsers must not store it.
          autoComplete="off"
          inputProps={{ spellCheck: false, autoCapitalize: 'off', autoCorrect: 'off', 'data-1p-ignore': 'true', 'data-lpignore': 'true', style: { fontFamily: 'monospace' } }}
          InputProps={{
            endAdornment: (
              <InputAdornment position="end">
                <Tooltip title={copied ? 'Copied' : 'Copy password'}>
                  <span>
                    <IconButton aria-label="Copy password" onClick={() => void copy()} disabled={disabled || value.length === 0} edge="end" sx={{ width: 44, height: 44 }}>
                      <ContentCopyIcon />
                    </IconButton>
                  </span>
                </Tooltip>
              </InputAdornment>
            ),
          }}
        />
        <Button
          variant="outlined"
          onClick={() => void generate()}
          disabled={disabled || generating}
          sx={{ minHeight: 56, minWidth: 120, width: { xs: '100%', sm: 'auto' }, flexShrink: 0 }}
        >
          {generating ? 'Generating…' : 'Generate'}
        </Button>
      </Box>
      {copied && (
        <Typography variant="caption" color="text.secondary" role="status">
          Copied to the clipboard.
        </Typography>
      )}
      {generateError && (
        <Typography variant="caption" color="error" role="alert" sx={{ display: 'block' }}>
          {generateError}
        </Typography>
      )}
      <StrengthBar password={value} minLength={minLength} />
      <PasswordChecklist checks={passwordChecks({ password: value, minLength, email, serverFailures })} />
    </Box>
  );
}

/** The notice under every administrator-set password (mocks 08 and 09). */
export const PASSWORD_SHOWN_ONCE =
  'Give it to the user yourself, over a channel you trust. Knecta stores a salted hash, never the password.';
