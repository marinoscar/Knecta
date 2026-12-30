/** What is chosen and how it came together (#1343): the tray under the lists, and on a phone a bar that opens the same as a sheet. */
import { useMemo, useRef, useState } from 'react';
import { Box, Button, Chip, LinearProgress, Paper, Typography } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { Close as RemoveIcon } from '@mui/icons-material';
import { MAX_RUN_TABLES } from '../../../services/catalog';
import { aboveBottomBar } from '../../../ui';
import { SelectionNotice } from './SelectionNotice';
import { selectionWays } from './selectionWays';
import { countedTables } from './useSelectMany';
import type { TablePicker } from './useTablePicker';

const n = (v: number) => v.toLocaleString('en-US');
/** Chips shown before the person asks for all. */
const SHOWN = 12;

export const TRAY_COUNT = 'wizard-tray-count';
const said = (count: number) => (count === 0 ? 'No tables selected' : `${countedTables(count)} selected`);

/** One chip per whole schema, per search, for the documents and for the tables picked by themselves. Removing one takes away its tables only. */
export function WayChips({ picker }: { picker: TablePicker }) {
  const { tables } = picker.selection;
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const names = picker.tree.connections;
  // A selection holds up to 2,000 tables: read once per change, not on every key typed
  const ways = useMemo(() => selectionWays(tables.values(), (id) => names.find((c) => c.id === id)?.name ?? 'Connection not available'), [tables, names]);
  if (ways.length === 0) return null;

  const remove = (key: string, at: number) => {
    // The focus goes to a neighbour, not back to the top of the page
    const buttons = list.current?.querySelectorAll('button');
    (buttons?.[at + 1] ?? buttons?.[at - 1])?.focus();
    picker.removeWay(key);
  };
  return (
    <>
      <Box component="ul" role="list" aria-label="How the tables were selected" ref={list} sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {(all ? ways : ways.slice(0, SHOWN)).map((way, at) => (
          <Box component="li" key={way.key} sx={{ minWidth: 0, maxWidth: '100%' }}>
            <Chip
              component="button"
              type="button"
              clickable
              variant="outlined"
              icon={<RemoveIcon fontSize="small" />}
              label={way.label}
              aria-label={`Remove: ${way.label}`}
              onClick={() => remove(way.key, at)}
              sx={{ maxWidth: '100%', height: { xs: 44, sm: 36 }, borderRadius: 22, fontWeight: 600, color: 'text.secondary' }}
            />
          </Box>
        ))}
      </Box>
      {ways.length > SHOWN && !all && (
        <Button size="small" onClick={() => setAll(true)} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
          Show {n(ways.length - SHOWN)} more
        </Button>
      )}
    </>
  );
}

function Limit({ count }: { count: number }) {
  return <LinearProgress variant="determinate" value={Math.min(100, (count / MAX_RUN_TABLES) * 100)} aria-label={`${n(count)} of the ${n(MAX_RUN_TABLES)} tables a model takes`} sx={{ height: 8, borderRadius: 4 }} />;
}

export function SelectionTray({ picker, onOpen }: { picker: TablePicker; onOpen: () => void }) {
  const count = picker.selection.tables.size;
  return (
    <>
      {/* What an action led to stays in sight, however far up the person is */}
      <Box sx={{ position: 'sticky', bottom: aboveBottomBar(8), zIndex: 2, '&:empty': { display: 'none' }, '& .MuiAlert-root': { boxShadow: 3 } }}>
        <SelectionNotice picker={picker} />
      </Box>
      <Paper
        variant="outlined"
        component="section"
        aria-label="Selection"
        sx={{ p: 2, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1.25, border: 2, borderColor: 'secondary.main', bgcolor: (t) => alpha(t.palette.primary.main, 0.08) }}
      >
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 2 }}>
          <Typography id={TRAY_COUNT} role="status" variant="subtitle1" sx={{ fontWeight: 600 }}>
            {said(count)}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            up to {n(MAX_RUN_TABLES)} per model
          </Typography>
        </Box>
        <Limit count={count} />
        <WayChips picker={picker} />
        {count > 0 ? (
          <Button aria-haspopup="dialog" onClick={onOpen} sx={{ alignSelf: 'flex-start', minHeight: 44, ml: -1, fontWeight: 600 }}>
            {count === 1 ? 'See the table' : `See the ${countedTables(count)}`}
          </Button>
        ) : (
          <Typography variant="body2" color="text.secondary">
            Tick tables, select all that a search finds, or add a whole schema.
          </Typography>
        )}
      </Paper>
    </>
  );
}

/** On a phone: always on screen, above the navigation bar. */
export function SelectionBar({ picker, onOpen }: { picker: TablePicker; onOpen: () => void }) {
  const count = picker.selection.tables.size;
  return (
    <Paper
      variant="outlined"
      component="section"
      aria-label="Selection"
      sx={{
        position: 'sticky', bottom: aboveBottomBar(8), zIndex: 2, mt: 2, px: 1.5, py: 1, display: 'flex', flexDirection: 'column', gap: 1, border: 2, borderColor: 'secondary.main', boxShadow: 3,
        // The gap under the bar shows the page's ground, not the list passing behind it
        '&::after': { content: '""', position: 'absolute', top: 'calc(100% + 2px)', left: -2, right: -2, height: 8, bgcolor: 'background.default' },
      }}
    >
      <SelectionNotice picker={picker} />
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Typography id={TRAY_COUNT} role="status" variant="subtitle2">
            {said(count)}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            up to {n(MAX_RUN_TABLES)} per model
          </Typography>
        </Box>
        <Button variant="outlined" aria-haspopup="dialog" disabled={count === 0} aria-label={`See the ${countedTables(count)}`} onClick={onOpen} sx={{ minHeight: 44 }}>
          See them
        </Button>
      </Box>
      <Limit count={count} />
    </Paper>
  );
}
