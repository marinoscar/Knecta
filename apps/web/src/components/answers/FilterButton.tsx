// One filter as one button: "Outcome ▾" opens its choices; once a choice is
// made the button reads "Outcome: Failed ×" and a click removes it.
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import CloseIcon from '@mui/icons-material/Close';
import { Autocomplete, Button, Menu, MenuItem, Popover, TextField } from '@mui/material';
import { useId, useState } from 'react';

export interface FilterButtonProps {
  label: string;
  value: string | undefined;
  options: ReadonlyArray<readonly [value: string, text: string]>;
  onChange: (value: string | null) => void;
  /** The options are only those seen so far: another value can be typed. */
  freeText?: boolean;
}

/** Below `md` a filter is a touch target: at least 44 px tall. */
export const TOUCH_BUTTON = { minHeight: { xs: 44, md: 36 } } as const;

export function FilterButton({ label, value, options, onChange, freeText = false }: FilterButtonProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const id = useId();
  const text = value === undefined ? null : (options.find(([v]) => v === value)?.[1] ?? value);
  const choose = (next: string | null) => {
    setAnchor(null);
    if (next) onChange(next);
  };

  return (
    <>
      <Button
        variant="outlined"
        color={text === null ? 'inherit' : 'primary'}
        endIcon={text === null ? <ArrowDropDownIcon /> : <CloseIcon fontSize="small" />}
        aria-label={text === null ? undefined : `${label}: ${text}, remove filter`}
        aria-haspopup={text === null ? (freeText ? 'dialog' : 'menu') : undefined}
        aria-controls={anchor ? id : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => (text === null ? setAnchor(e.currentTarget) : onChange(null))}
        sx={{
          ...TOUCH_BUTTON,
          maxWidth: '100%',
          overflowWrap: 'anywhere',
          ...(text === null ? { color: 'text.secondary', borderColor: 'divider' } : { color: 'text.primary', bgcolor: 'action.selected' }),
        }}
      >
        {text === null ? label : `${label}: ${text}`}
      </Button>
      {freeText ? (
        <Popover id={id} open={Boolean(anchor)} anchorEl={anchor} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }} slotProps={{ paper: { role: 'dialog', 'aria-label': label, sx: { p: 2, width: 300, maxWidth: 'calc(100vw - 32px)' } } }}>
          <Autocomplete
            freeSolo
            openOnFocus
            options={options.map(([v]) => v)}
            onChange={(e, next) => {
              // The focus goes back to the button at once: without this, the same Enter would press it and remove the filter.
              e.preventDefault();
              choose(next?.trim() || null);
            }}
            renderInput={(input) => <TextField {...input} autoFocus size="small" label={label} helperText="Choose one, or type a name and press Enter" />}
          />
        </Popover>
      ) : (
        <Menu id={id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ paper: { sx: { maxHeight: 400 } } }}>
          {options.map(([v, optionText]) => (
            <MenuItem key={v} onClick={() => choose(v)} sx={{ minHeight: 44 }}>
              {optionText}
            </MenuItem>
          ))}
        </Menu>
      )}
    </>
  );
}
