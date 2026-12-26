// A field for a large whole number: typed without separators, shown with them
// ("2,000,000") when it is not focused. The value stays text, so an empty or
// wrong entry is kept as typed and the caller says what is wrong with it.
import { TextField, type TextFieldProps } from '@mui/material';
import { useState } from 'react';

import { parseWholeNumber } from '../../config/aiUsageLimits';
import { formatTokensFull } from '../../utils/formatTokens';

export type WholeNumberFieldProps = Omit<TextFieldProps, 'value' | 'onChange' | 'onFocus' | 'onBlur' | 'type'> & {
  value: string;
  onChange: (text: string) => void;
};

export function WholeNumberField({ value, onChange, inputProps, ...rest }: WholeNumberFieldProps) {
  const [focused, setFocused] = useState(false);
  const number = parseWholeNumber(value);
  return (
    <TextField
      {...rest}
      value={focused || number === null ? value : formatTokensFull(number)}
      onChange={(e) => onChange(e.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      inputProps={{ inputMode: 'numeric', autoComplete: 'off', ...inputProps }}
    />
  );
}
