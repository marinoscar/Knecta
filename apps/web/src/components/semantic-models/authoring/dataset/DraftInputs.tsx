/**
 * Inputs of the dataset and field forms (#623) that write into a draft
 * fragment: the text goes in as typed and is trimmed when the input loses
 * focus, so a space between two words can be typed.
 */
import { Autocomplete, Chip, TextField, type TextFieldProps } from '@mui/material';
import { useState, type ReactNode } from 'react';

export const TOUCH = { '& .MuiInputBase-root': { minHeight: 44 } };

export interface DraftTextProps extends Omit<TextFieldProps, 'value' | 'onChange' | 'onBlur'> {
  value: string;
  onValue: (value: string) => void;
  mono?: boolean;
  readOnly?: boolean;
}

export function DraftText({ value, onValue, mono = false, readOnly = false, required, ...rest }: DraftTextProps) {
  return (
    <TextField
      fullWidth
      value={value}
      required={required}
      onChange={(e) => onValue(e.target.value)}
      onBlur={() => {
        if (!readOnly && value !== value.trim()) onValue(value.trim());
      }}
      InputProps={{ readOnly, ...(mono ? { sx: { fontFamily: 'monospace' } } : {}) }}
      sx={TOUCH}
      {...rest}
    />
  );
}

export interface ChipsInputProps {
  label: string;
  value: string[];
  onValue: (value: string[]) => void;
  /** What can be chosen; empty for free text only. */
  options?: string[];
  /** Text that is not one of the options can be added. */
  freeSolo?: boolean;
  /** "purchases, tickets" becomes two texts. */
  commaSeparated?: boolean;
  placeholder?: string;
  mono?: boolean;
  readOnly?: boolean;
  error?: boolean;
  helperText?: ReactNode;
  required?: boolean;
}

/** Several short texts as chips: a key's fields, synonyms. Text left in the input is added when it loses focus. */
export function ChipsInput({ label, value, onValue, options = [], freeSolo = false, commaSeparated = false, placeholder, mono = false, readOnly = false, error, helperText, required = false }: ChipsInputProps) {
  const [typed, setTyped] = useState('');
  const put = (next: string[]) => {
    const seen = new Set<string>();
    onValue((commaSeparated ? next.flatMap((s) => s.split(',')) : next).map((s) => s.trim()).filter((s) => s && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase())));
    setTyped('');
  };
  const font = mono ? { fontFamily: 'monospace' } : undefined;
  return (
    <Autocomplete
      multiple
      fullWidth
      freeSolo={freeSolo}
      forcePopupIcon={options.length > 0}
      disableClearable
      filterSelectedOptions
      options={options}
      value={value}
      inputValue={typed}
      onInputChange={(_e, v, reason) => reason !== 'reset' && setTyped(v)}
      onChange={(_e, next) => put(next as string[])}
      onBlur={() => {
        if (freeSolo && typed.trim()) put([...value, typed]);
        else setTyped('');
      }}
      readOnly={readOnly}
      noOptionsText="No field left to choose"
      ListboxProps={{ style: font }}
      renderTags={(tags, getTagProps) =>
        tags.map((t, index) => {
          const { key, onDelete, ...tag } = getTagProps({ index });
          return <Chip key={key} variant="outlined" size="small" label={t} sx={font} {...tag} onDelete={readOnly ? undefined : onDelete} />;
        })
      }
      renderInput={(params) => (
        <TextField {...params} label={label} error={error} helperText={helperText} placeholder={freeSolo || value.length === 0 ? placeholder : undefined} InputLabelProps={{ ...params.InputLabelProps, shrink: true, required }} inputProps={{ ...params.inputProps, 'aria-required': required || undefined }} />
      )}
      sx={TOUCH}
    />
  );
}
