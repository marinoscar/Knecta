import { MenuItem, TextField } from '@mui/material';
import type { CatalogTableType } from '../../../services/catalog';

const OPTIONS: { value: CatalogTableType | 'all'; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'table', label: 'Tables' },
  { value: 'view', label: 'Views' },
  { value: 'files', label: 'Files' },
];

/** What kind of table to list; undefined lists them all. */
export function TableTypeFilter({ value, onChange }: { value: CatalogTableType | undefined; onChange: (value: CatalogTableType | undefined) => void }) {
  return (
    <TextField
      select
      label="Type"
      value={value ?? 'all'}
      onChange={(e) => onChange(e.target.value === 'all' ? undefined : (e.target.value as CatalogTableType))}
      sx={{ minWidth: 120 }}
    >
      {OPTIONS.map((o) => (
        <MenuItem key={o.value} value={o.value} sx={{ minHeight: 44 }}>
          {o.label}
        </MenuItem>
      ))}
    </TextField>
  );
}
