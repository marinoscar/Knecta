/**
 * A view's own choices in the graph toolbar (#512: the Overview's Arrange and
 * Show): a segmented switch with its name on a wide screen and in full
 * screen, a section of a menu on a phone.
 */
import { Box, ListItemText, ListSubheader, MenuItem, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { Check as CheckIcon } from '@mui/icons-material';

/** A choice of the view itself, drawn as a segmented switch (or a section of a menu on a phone). */
export interface ToolbarChoice {
  key: string;
  /** Names the switch: "Arrange", "Show". */
  label: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  onChange: (value: string) => void;
}

/** The switch of one choice, with its name before it. */
export function ChoiceSwitch({ choice }: { choice: ToolbarChoice }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
      <Typography variant="caption" color="text.secondary" aria-hidden>
        {choice.label}
      </Typography>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={choice.value}
        aria-label={choice.label}
        onChange={(_e, value: string | null) => value && choice.onChange(value)}
      >
        {choice.options.map((o) => (
          <ToggleButton key={o.value} value={o.value} sx={{ px: 1.25, textTransform: 'none', minHeight: { xs: 44, sm: 'auto' } }}>
            {o.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </Box>
  );
}

/** The options of the choices as sections of a menu (phone). */
export function choiceMenuItems(choices: ToolbarChoice[], close: () => void) {
  return choices.flatMap((choice) => [
    <ListSubheader key={`${choice.key}:label`}>{choice.label}</ListSubheader>,
    ...choice.options.map((o) => (
      <MenuItem
        key={`${choice.key}:${o.value}`}
        role="menuitemradio"
        aria-checked={o.value === choice.value}
        selected={o.value === choice.value}
        onClick={() => {
          close();
          choice.onChange(o.value);
        }}
        sx={{ minHeight: 44 }}
      >
        <ListItemText>{o.label}</ListItemText>
        {o.value === choice.value && <CheckIcon fontSize="small" color="primary" />}
      </MenuItem>
    )),
  ]);
}
