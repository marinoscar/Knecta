import { useState } from 'react';
import { Alert, Box, Button, Divider, IconButton, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import { MAX_RUN_CONNECTIONS, MAX_RUN_TABLES, schemaLabel } from '../../../services/catalog';
import { timeRange, useColumnsPerCall } from './estimate';
import type { TablePicker } from './useTablePicker';
import { tableKey, type SelectedTable } from './useTableSelection';

/** Tables shown per connection, and how many more each "Show more" adds. */
const SHOWN = 5;
const STEP = 50;

const n = (v: number) => v.toLocaleString('en-US');
const NUMBER_WORDS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const inWords = (v: number) => NUMBER_WORDS[v - 2] ?? n(v);

function Fact({ label, children }: { label: string; children: string }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 2 }}>
      <Typography component="dt" variant="body2" color="text.secondary">
        {label}
      </Typography>
      <Typography component="dd" variant="body2" sx={{ m: 0, textAlign: 'right' }}>
        {children}
      </Typography>
    </Box>
  );
}

/** Right panel: what the model will read, and roughly how long that takes. */
export function SelectedPanel({ picker }: { picker: TablePicker }) {
  const { selection, nameOf, unusable } = picker;
  const [shown, setShown] = useState<Record<string, number>>({});
  const { columnsPerCall, known: settingKnown } = useColumnsPerCall();

  const tables = [...selection.tables.values()];
  const groups = selection.connectionIds.map((id) => ({ id, tables: tables.filter((t) => t.connectionId === id) }));
  const counted = tables.filter((t) => t.columnCount !== undefined);
  const columns = counted.reduce((sum, t) => sum + (t.columnCount ?? 0), 0);
  const uncounted = tables.length - counted.length;

  return (
    <Box component="section" aria-labelledby="wizard-selected-title" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1 }}>
        <Typography id="wizard-selected-title" component="h2" variant="h6">
          Selected
        </Typography>
        <Typography variant="body2" role="status" sx={{ color: 'secondary.main', fontWeight: 600 }}>
          {n(tables.length)} {tables.length === 1 ? 'table' : 'tables'}
        </Typography>
      </Box>

      {tables.length === 0 && (
        <Typography variant="body2" color="text.secondary">
          Tick tables from any connection. The model uses the connections they come from.
        </Typography>
      )}

      {groups.map((group) => {
        const limit = shown[group.id] ?? SHOWN;
        const rest = group.tables.length - limit;
        const name = nameOf(group.id);
        const test = picker.tests[group.id];
        return (
          <Box key={group.id}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <Typography component="h3" variant="subtitle2" sx={{ flex: '1 1 0', minWidth: 0, overflowWrap: 'anywhere' }}>
                {name}{' '}
                <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>
                  ({n(group.tables.length)})
                </Box>
              </Typography>
              <Button size="small" color="inherit" aria-label={`Remove all tables of ${name}`} onClick={() => selection.remove(group.tables.map(tableKey))} sx={{ minHeight: 44 }}>
                Remove all
              </Button>
            </Box>
            {unusable.includes(group.id) && (
              <Alert severity="error" sx={{ mb: 1 }}>
                {picker.connectionOf(group.id) ? 'Knecta cannot list the tables of this type of connection yet. Remove them to go on.' : 'This connection no longer exists. Remove its tables to go on.'}
              </Alert>
            )}
            {picker.needsTest(group.id) && (
              <Alert
                severity={test?.state === 'failed' ? 'error' : 'warning'}
                sx={{ mb: 1, flexWrap: 'wrap', overflowWrap: 'anywhere' }}
                action={
                  picker.canTest ? (
                    <Button color="inherit" size="small" disabled={test?.state === 'testing'} onClick={() => void picker.test(group.id)} sx={{ minHeight: { xs: 44, md: 32 }, whiteSpace: 'nowrap' }}>
                      {test?.state === 'testing' ? 'Testing...' : 'Test it'}
                    </Button>
                  ) : undefined
                }
              >
                {test?.state === 'failed' ? `The test failed${test.message ? `: ${test.message}` : '.'}` : 'A run needs a tested connection.'}
              </Alert>
            )}
            <Box component="ul" aria-label={`Selected tables of ${name}`} sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              {group.tables.slice(0, limit).map((t) => (
                <SelectedRow key={tableKey(t)} table={t} onRemove={() => selection.remove([tableKey(t)])} />
              ))}
            </Box>
            {rest > 0 && (
              <Button size="small" onClick={() => setShown((s) => ({ ...s, [group.id]: limit + STEP }))} sx={{ minHeight: 44 }}>
                {rest > STEP ? `Show ${STEP} more of ${n(rest)}` : `Show ${n(rest)} more`}
              </Button>
            )}
          </Box>
        );
      })}

      {tables.length > 0 && (
        <>
          <Divider />
          <Box component="dl" sx={{ m: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            <Fact label="Connections used">{n(groups.length)}</Fact>
            <Fact label="Columns to profile">{counted.length === 0 ? 'Not known' : uncounted > 0 ? `more than ${n(columns)}` : `about ${n(columns)}`}</Fact>
            <Fact label="Estimated time">{counted.length === 0 ? 'Not known' : uncounted > 0 ? `more than ${timeRange(columns, columnsPerCall)}` : timeRange(columns, columnsPerCall)}</Fact>
          </Box>
          <Typography variant="caption" color="text.secondary">
            {uncounted > 0 && `The source does not report the columns of ${uncounted === tables.length ? (uncounted === 1 ? 'this table' : 'these tables') : `${n(uncounted)} of the tables`}${counted.length > 0 ? ', so they are not in the estimate' : ''}. `}
            {counted.length > 0 && `A rough guide: ${columnsPerCall} columns per AI call${settingKnown ? '' : ' (the default setting; yours may differ)'}, about a minute each.`}
          </Typography>
        </>
      )}
      {groups.length > 1 && (
        <Alert severity="warning" variant="outlined" icon={false}>
          <Box component="strong" sx={{ display: 'block', color: 'warning.main' }}>
            Tables from {inWords(groups.length)} connections.
          </Box>
          Relationships between them are proved on sampled keys and joined in DuckDB, not in one warehouse.
        </Alert>
      )}
      {(tables.length >= MAX_RUN_TABLES || groups.length >= MAX_RUN_CONNECTIONS) && (
        <Alert severity="info">
          {tables.length >= MAX_RUN_TABLES ? `This is the most tables a model takes: ${n(MAX_RUN_TABLES)}.` : `This is the most connections a model takes: ${MAX_RUN_CONNECTIONS}.`}
        </Alert>
      )}
    </Box>
  );
}

function SelectedRow({ table, onRemove }: { table: SelectedTable; onRemove: () => void }) {
  const path = `${table.database} / ${schemaLabel(table.schema)}`;
  return (
    <Box component="li" sx={{ display: 'flex', alignItems: 'center', border: 1, borderColor: 'divider', borderRadius: 1, pl: 1.5, py: 0.25 }}>
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
          {table.table}
        </Typography>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {path}
        </Typography>
      </Box>
      <Tooltip title="Remove">
        <IconButton aria-label={`Remove ${table.table}, ${path}`} onClick={onRemove} sx={{ width: 44, height: 44 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}
