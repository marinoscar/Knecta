import { Typography } from '@mui/material';

/** "and 2 more you cannot see", "1 you cannot see". Empty for none. */
export const hiddenText = (hidden: number | undefined, shown: number): string => {
  if (!hidden) return '';
  const count = hidden.toLocaleString('en-US');
  return shown > 0 ? `and ${count} more you cannot see` : `${count} you cannot see`;
};

/** Under a list the API shortened to what the reader has access to. */
export function HiddenCount({ hidden, shown }: { hidden: number | undefined; shown: number }) {
  const text = hiddenText(hidden, shown);
  return text ? (
    <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
      {text}
    </Typography>
  ) : null;
}
