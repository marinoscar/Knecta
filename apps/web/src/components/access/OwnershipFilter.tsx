import { FormControl, InputLabel, MenuItem, Select, Typography } from '@mui/material';
import { useId } from 'react';

import { MOST_SEARCHED, type Ownership } from '../../services/ownedItems';

export type OwnershipChoice = Ownership | '';

/** All, Mine or Shared with me, in the filters of a list. */
export function OwnershipFilter({ value, onChange }: { value: OwnershipChoice; onChange: (value: OwnershipChoice) => void }) {
  const labelId = useId();
  return (
    // As wide as its text from `sm` up: a fixed width cut "Shared with me"
    <FormControl size="small" sx={{ width: { xs: '100%', sm: 'auto' }, minWidth: { sm: 160 } }}>
      <InputLabel id={labelId} shrink>
        Owner
      </InputLabel>
      <Select
        labelId={labelId}
        label="Owner"
        notched
        displayEmpty
        value={value}
        onChange={(e) => onChange(e.target.value as OwnershipChoice)}
      >
        <MenuItem value="">All</MenuItem>
        <MenuItem value="mine">Mine</MenuItem>
        <MenuItem value="shared">Shared with me</MenuItem>
      </Select>
    </FormControl>
  );
}

/** Said when the filter could not look at everything. */
export function OwnershipCut({ truncated }: { truncated: boolean }) {
  if (!truncated) return null;
  return (
    <Typography variant="body2" color="text.secondary" role="status" sx={{ mb: 2 }}>
      Only the first {MOST_SEARCHED.toLocaleString('en-US')} items were searched. Use Search to narrow the list.
    </Typography>
  );
}
