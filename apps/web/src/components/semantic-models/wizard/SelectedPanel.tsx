import { useId, useRef, useState } from 'react';
import { Alert, Box, Button, IconButton, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import { MAX_RUN_CONNECTIONS, MAX_RUN_TABLES, schemaLabel } from '../../../services/catalog';
import { timeRange, useColumnsPerCall } from './estimate';
import type { TablePicker } from './useTablePicker';
import { tableKey, type SelectedTable } from './useTableSelection';

/** Tables shown per connection, and how many more each "Show more" adds. The panel scrolls with the page, so it starts short. */
const SHOWN = { panel: 5, sheet: 50 };
const STEP = 50;

const n = (v: number) => v.toLocaleString('en-US');
const NUMBER_WORDS = ['two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const inWords = (v: number) => NUMBER_WORDS[v - 2] ?? n(v);

const more = (rest: number) => (rest > STEP ? `Show ${STEP} more of ${n(rest)}` : `Show ${n(rest)} more`);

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

export interface SelectedPanelProps {
  picker: TablePicker;
  /** Closes the sheet; without it this is the panel beside the screens. */
  onClose?: () => void;
}

/** The chosen tables, what the model will read and roughly how long that takes: a sheet, or a panel from `lg` (#890, D4). */
export function SelectedPanel({ picker, onClose }: SelectedPanelProps) {
  const { selection, nameOf, unusable } = picker;
  const [shown, setShown] = useState<Record<string, number>>({});
  const { columnsPerCall, known: settingKnown } = useColumnsPerCall();
  const title = useRef<HTMLHeadingElement>(null);

  const tables = [...selection.tables.values()];
  const groups = selection.connectionIds.map((id) => ({ id, tables: tables.filter((t) => t.connectionId === id) }));
  const counted = tables.filter((t) => t.columnCount !== undefined);
  const columns = counted.reduce((sum, t) => sum + (t.columnCount ?? 0), 0);
  const uncounted = tables.length - counted.length;

  const focusTitle = () => title.current?.focus({ preventScroll: true });

  return (
    <Box component="section" aria-labelledby="wizard-selected-title" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0, minHeight: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 44, flexShrink: 0 }}>
        <Typography id="wizard-selected-title" ref={title} tabIndex={-1} component="h2" variant="h6" sx={{ flex: '1 1 0', minWidth: 0, '&:focus': { outline: 'none' } }}>
          Selected tables
        </Typography>
        {tables.length > 0 && (
          <Button
            color="inherit"
            onClick={() => {
              picker.clear();
              focusTitle();
            }}
            sx={{ minHeight: 44, color: 'text.secondary' }}
          >
            Clear all
          </Button>
        )}
        {onClose && (
          <Button onClick={onClose} sx={{ minHeight: 44 }}>
            Close
          </Button>
        )}
      </Box>

      {/* The sheet scrolls below its header; the panel scrolls with the page */}
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, ...(onClose && { overflowY: 'auto', minHeight: 0, '& > *': { flexShrink: 0 } }) }}>
        {tables.length === 0 && (
          <Typography variant="body2" color="text.secondary">
            Tick tables from any connection. The model uses the connections they come from.
          </Typography>
        )}

        {groups.map((group) => {
          const first = onClose ? SHOWN.sheet : SHOWN.panel;
          const limit = shown[group.id] ?? first;
          const rest = group.tables.length - limit;
          const name = nameOf(group.id);
          const test = picker.tests[group.id];
          const broken = unusable.includes(group.id);
          return (
            <Box key={group.id}>
              {broken && (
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
              <Box component="ul" role="list" aria-label={`Selected tables of ${name}`} sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {group.tables.slice(0, limit).map((t) => (
                  <SelectedRow key={tableKey(t)} table={t} connection={name} onRemove={() => selection.remove([tableKey(t)])} focusTitle={focusTitle} />
                ))}
              </Box>
              {(rest > 0 || broken || group.tables.length > SHOWN.panel) && (
                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                  {rest > 0 && (
                    <Button size="small" aria-label={`${more(rest)} tables of ${name}`} onClick={() => setShown((s) => ({ ...s, [group.id]: limit + STEP }))} sx={{ minHeight: 44 }}>
                      {more(rest)}
                    </Button>
                  )}
                  <Button
                    size="small"
                    color="inherit"
                    aria-label={`Remove all tables of ${name}`}
                    onClick={() => {
                      selection.remove(group.tables.map(tableKey));
                      focusTitle();
                    }}
                    sx={{ minHeight: 44, color: 'text.secondary', overflowWrap: 'anywhere' }}
                  >
                    Remove all {n(group.tables.length)} of {name}
                  </Button>
                </Box>
              )}
            </Box>
          );
        })}

        {tables.length > 0 && (
          <>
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
    </Box>
  );
}

interface SelectedRowProps {
  table: SelectedTable;
  connection: string;
  onRemove: () => void;
  focusTitle: () => void;
}

function SelectedRow({ table, connection, onRemove, focusTitle }: SelectedRowProps) {
  const source = useId();
  const row = useRef<HTMLLIElement>(null);
  const remove = () => {
    // The focus goes to the next row, not back to the top of the page
    const near = (row.current?.nextElementSibling ?? row.current?.previousElementSibling)?.querySelector('button');
    if (near) near.focus();
    else focusTitle();
    onRemove();
  };
  return (
    <Box component="li" ref={row} sx={{ display: 'flex', alignItems: 'center', borderBottom: 1, borderColor: 'divider', py: 0.75 }}>
      <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
        <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
          {table.table}
        </Typography>
        <Typography id={source} variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
          {connection} · {table.database} / {schemaLabel(table.schema)}
        </Typography>
      </Box>
      <Tooltip title="Remove">
        <IconButton aria-label={`Remove ${table.table}`} aria-describedby={source} onClick={remove} sx={{ width: 44, height: 44 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
}
