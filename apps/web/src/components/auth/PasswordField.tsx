import { useState } from 'react';
import { IconButton, InputAdornment, TextField, type TextFieldProps } from '@mui/material';
import { Visibility, VisibilityOff } from '@mui/icons-material';

export type PasswordFieldProps = Omit<TextFieldProps, 'type'> & {
  /** `current-password` to sign in, `new-password` to choose one. */
  autoComplete: 'current-password' | 'new-password';
};

/**
 * A password input with a show and hide toggle (44 px touch target). The
 * `autocomplete` value is required so password managers fill or save it.
 */
export function PasswordField({ autoComplete, label, InputProps, ...rest }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);
  const name = typeof label === 'string' ? label.toLowerCase() : 'password';
  return (
    <TextField
      {...rest}
      label={label}
      type={visible ? 'text' : 'password'}
      autoComplete={autoComplete}
      InputProps={{
        ...InputProps,
        endAdornment: (
          <InputAdornment position="end">
            <IconButton
              aria-label={visible ? `Hide ${name}` : `Show ${name}`}
              aria-pressed={visible}
              onClick={() => setVisible((v) => !v)}
              onMouseDown={(e) => e.preventDefault()}
              edge="end"
              sx={{ width: 44, height: 44 }}
            >
              {visible ? <VisibilityOff /> : <Visibility />}
            </IconButton>
          </InputAdornment>
        ),
      }}
    />
  );
}
