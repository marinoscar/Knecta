/** Small pieces of the query screens (#672): the Read-only chip, a table chip, the read-only SQL block. */
import { Box, Chip, Typography } from '@mui/material';
import { DataObject as QueryIcon, LockOutlined as LockIcon, TableChartOutlined as TableIcon } from '@mui/icons-material';

/** "Read-only": a lock and the words, never colour alone. */
export function ReadOnlyChip() {
  return <Chip size="small" color="success" variant="outlined" icon={<LockIcon aria-hidden />} label="Read-only" />;
}

/** "Query": the source of this dataset is a query, not a table. */
export function QueryChip() {
  return <Chip size="small" color="info" variant="outlined" icon={<QueryIcon aria-hidden />} label="Query" />;
}

/** The tables a query reads, as chips after a label. Nothing when none is known. */
export function ReadsChips({ tables, label = 'Reads' }: { tables: string[]; label?: string }) {
  if (tables.length === 0) return null;
  return (
    <Box component="ul" aria-label="Tables the query reads" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, m: 0, p: 0, listStyle: 'none', minWidth: 0 }}>
      <Typography component="li" aria-hidden variant="caption" color="text.secondary">
        {label}
      </Typography>
      {tables.map((t) => (
        <Box component="li" key={t} sx={{ minWidth: 0, maxWidth: '100%' }}>
          <Chip size="small" variant="outlined" icon={<TableIcon aria-hidden />} label={t} sx={{ maxWidth: '100%', '& .MuiChip-label': { fontFamily: 'monospace' } }} />
        </Box>
      ))}
    </Box>
  );
}
