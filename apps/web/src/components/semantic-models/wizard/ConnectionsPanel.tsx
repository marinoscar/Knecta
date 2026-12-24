import { useState } from 'react';
import { Box, Button, ButtonBase, Chip, Divider, TextField, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Add as AddIcon } from '@mui/icons-material';
import { testNewConnection } from '../../../services/api';
import { ErrorBanner, ListSkeleton } from '../../../ui';
import type { CreateConnectionPayload } from '../../../types';
import { ConnectionDialog } from '../../connections/ConnectionDialog';
import { ConnectionTree } from './ConnectionTree';
import type { ConnectionChip, TablePicker } from './useTablePicker';

const CHIPS: { key: ConnectionChip; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'warehouse', label: 'Warehouses' },
  { key: 'files', label: 'Files' },
  { key: 'selected', label: 'With selected' },
];

/** Left panel: every connection, filtered, with its databases and schemas. */
export function ConnectionsPanel({ picker }: { picker: TablePicker }) {
  const { tree, visible, chip, chipCounts } = picker;
  const [adding, setAdding] = useState(false);

  // Said only when every connection that can be read is counted
  const counts = tree.connections.filter((c) => c.capabilities.discovery).map((c) => tree.tableCount(c));
  const total = counts.length > 0 && counts.every((c) => c !== undefined) ? counts.reduce<number>((sum, c) => sum + (c ?? 0), 0) : undefined;
  const everywhere = picker.scope.kind === 'all';

  return (
    <Box component="section" aria-labelledby="wizard-connections-title" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Typography id="wizard-connections-title" component="h2" variant="overline" color="text.secondary" sx={{ letterSpacing: '0.1em', lineHeight: 1.5 }}>
        Connections
      </Typography>
      <TextField
        size="small"
        label="Filter"
        placeholder="Name or type"
        value={picker.filterText}
        onChange={(e) => picker.setFilterText(e.target.value)}
        InputLabelProps={{ shrink: true }}
        sx={{ '& .MuiInputBase-root': { minHeight: 44 } }}
      />
      <Box role="group" aria-label="Show connections" sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
        {CHIPS.map(({ key, label }) => (
          <Chip
            key={key}
            label={`${label} ${chipCounts[key]}`}
            component="button"
            clickable
            aria-pressed={chip === key}
            onClick={() => picker.setChip(key)}
            color={chip === key ? 'primary' : 'default'}
            variant={chip === key ? 'filled' : 'outlined'}
            sx={{ height: { xs: 44, md: 32 }, borderRadius: 22 }}
          />
        ))}
      </Box>
      {tree.error && <ErrorBanner error={tree.error} onRetry={() => void tree.reload()} retryLabel="Try again" />}
      {tree.status === 'loading' ? (
        <ListSkeleton rows={5} />
      ) : (
        tree.connections.length > 0 && (
          <Box sx={{ maxHeight: { sm: 340, lg: 620 }, overflowY: { sm: 'auto' }, mx: -1, px: 1 }}>
            <ButtonBase
              aria-pressed={everywhere}
              onClick={() => picker.setScope({ kind: everywhere ? 'opened' : 'all' })}
              sx={{
                width: '100%',
                minHeight: 44,
                px: 1,
                mb: 0.5,
                borderRadius: 1,
                justifyContent: 'space-between',
                typography: 'body2',
                bgcolor: (t) => (everywhere ? alpha(t.palette.primary.main, 0.16) : 'transparent'),
                '&:hover': { bgcolor: (t) => (everywhere ? alpha(t.palette.primary.main, 0.2) : t.palette.action.hover) },
                '&.Mui-focusVisible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 },
              }}
            >
              <span>All connections</span>
              {total !== undefined && (
                <Box component="span" sx={{ color: 'text.secondary' }}>
                  {total.toLocaleString('en-US')}
                </Box>
              )}
            </ButtonBase>
            {visible.length > 0 ? (
              <ConnectionTree picker={picker} />
            ) : (
              <Typography variant="body2" color="text.secondary" role="status" sx={{ p: 1 }}>
                {chip === 'selected' && picker.selection.tables.size === 0 ? 'No table is selected yet.' : 'No connection matches the filter.'}
              </Typography>
            )}
          </Box>
        )
      )}
      {tree.status === 'ready' && tree.connections.length === 0 && (
        <Typography variant="body2" color="text.secondary" role="status">
          {picker.canAddConnection ? 'There are no connections yet. Add one to choose its tables.' : 'There are no connections yet. Ask an administrator to add one.'}
        </Typography>
      )}
      {picker.canAddConnection && (
        <>
          <Divider />
          <Button startIcon={<AddIcon />} onClick={() => setAdding(true)} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
            New connection
          </Button>
          <ConnectionDialog open={adding} onClose={() => setAdding(false)} onSave={(data) => picker.addConnection(data as CreateConnectionPayload)} onTestNew={testNewConnection} />
        </>
      )}
    </Box>
  );
}
