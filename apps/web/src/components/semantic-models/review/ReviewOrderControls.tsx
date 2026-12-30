/** The order of a review list and its "No source beyond names" filter (#1350), and the line of a row that says where the element comes from. */
import { Checkbox, FormControlLabel, MenuItem, Skeleton, TextField, Typography } from '@mui/material';
import type { ElementSort, ModelElement } from '../../../services/semanticModelElements';
import type { PartNames } from './provenanceText';
import { sourceInShort } from './reviewReasons';
import type { ReviewOrder } from './useReviewOrder';

const SORTS: { value: ElementSort; label: string }[] = [
  { value: 'review', label: 'Review first' },
  { value: 'name', label: 'Name' },
];

export function SortSelect({ order, fullWidth = false }: { order: ReviewOrder; fullWidth?: boolean }) {
  return (
    <TextField
      select
      size="small"
      label="Order"
      value={order.sort}
      onChange={(e) => order.setSort(e.target.value as ElementSort)}
      sx={{ width: fullWidth ? '100%' : { xs: '100%', sm: 160 }, '& .MuiInputBase-root .MuiSelect-select.MuiInputBase-input': { minHeight: 44, boxSizing: 'border-box', display: 'flex', alignItems: 'center' } }}
    >
      {SORTS.map((s) => (
        <MenuItem key={s.value} value={s.value} sx={{ minHeight: 44 }}>
          {s.label}
        </MenuItem>
      ))}
    </TextField>
  );
}

/** `of` names the list for a screen reader when a screen has two. */
export function NamesOnlyFilter({ order, of }: { order: ReviewOrder; of?: string }) {
  return (
    <FormControlLabel
      control={<Checkbox checked={order.namesOnly} onChange={(e) => order.setNamesOnly(e.target.checked)} inputProps={of ? { 'aria-label': `No source beyond names, ${of}` } : undefined} />}
      label="No source beyond names"
      slotProps={{ typography: { variant: 'body2' } }}
      sx={{ minHeight: 44, mr: 0 }}
    />
  );
}

/** `names` as `useContextPartNames` gives it: undefined while they are read. */
export function SourceLine({ element, names }: { element: Pick<ModelElement, 'origin' | 'provenance'>; names: PartNames | undefined }) {
  if (names === undefined && element.provenance?.some((e) => e.partId)) return <Skeleton component="span" variant="text" width="60%" sx={{ display: 'block' }} />;
  const text = sourceInShort(element, names ?? null);
  if (!text) return null;
  return (
    <Typography
      component="span"
      variant="caption"
      color="text.secondary"
      sx={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}
    >
      {text}
    </Typography>
  );
}
