/**
 * The rows of a table picker, one table each: a table on a wide screen, cards
 * on a narrow one, or plain lines inside a frame of the caller. `multiple`
 * ticks (the wizard), `single` chooses one (the dataset editor). It renders the
 * page it is given and nothing else.
 */
import { type MouseEvent, type ReactNode } from 'react';
import { Box, Checkbox, Chip, IconButton, Link, Radio, RadioGroup, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tooltip, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { ViewColumnOutlined as ColumnsIcon } from '@mui/icons-material';

export interface TableListItem {
  key: string;
  name: string;
  /** "Table", "View", "Files". */
  type: string;
  description?: string;
  /** Where the table is; shown when `showSource`. */
  source?: { connection: string; path: string };
  /** Undefined or null: the source does not report it. */
  rows?: number | null;
  columns?: number | null;
}

export interface TableListProps {
  items: readonly TableListItem[];
  /** The list's accessible name. */
  label: string;
  mode: 'single' | 'multiple';
  isSelected: (key: string) => boolean;
  onToggle: (key: string) => void;
  /** Opens the columns of a table: a click on the row in `multiple`, a button in both. */
  onPreview?: (key: string) => void;
  /** Cards in place of the table (a narrow screen). */
  cards?: boolean;
  /** One line per table and no frame or heading, for a list inside a group. `type` is a tag, shown when it is not empty. */
  lines?: boolean;
  showSource?: boolean;
  showColumns?: boolean;
  /** What stands for a count the source does not report. */
  unknown?: string;
  /** 1.2M in place of 1,204,331; the full number is the tooltip. */
  compactNumbers?: boolean;
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const full = (v: number) => v.toLocaleString('en-US');

const selectedRow = (theme: Theme) => ({
  bgcolor: alpha(theme.palette.primary.main, 0.14),
  boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}`,
});

/** A control inside the row handles its own click. */
const fromControl = (e: MouseEvent) => (e.target as Element).closest('input, button, a') !== null;

function Name({ item, onPreview }: { item: TableListItem; onPreview?: (key: string) => void }) {
  const text = { fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'anywhere', textAlign: 'left' } as const;
  return onPreview ? (
    <Link component="button" type="button" underline="hover" color="text.primary" variant="body2" aria-label={`Show the columns of ${item.name}`} onClick={() => onPreview(item.key)} sx={text}>
      {item.name}
    </Link>
  ) : (
    <Typography component="span" variant="body2" sx={text}>
      {item.name}
    </Typography>
  );
}

export function TableList({ items, label, mode, isSelected, onToggle, onPreview, cards, lines, showSource, showColumns, unknown = 'Not known', compactNumbers }: TableListProps) {
  const single = mode === 'single';
  const rowClick = (key: string) => (e: MouseEvent) => {
    if (fromControl(e)) return;
    if (single || !onPreview) onToggle(key);
    else onPreview(key);
  };
  const control = (item: TableListItem) => {
    const name = [item.name, item.source && `${item.source.connection}, ${item.source.path}`].filter(Boolean).join(', ');
    return single ? (
      <Radio value={item.key} inputProps={{ 'aria-label': name }} sx={{ width: 44, height: 44 }} />
    ) : (
      <Checkbox checked={isSelected(item.key)} onChange={() => onToggle(item.key)} inputProps={{ 'aria-label': `Select ${name}` }} sx={{ width: 44, height: 44 }} />
    );
  };
  const count = (v: number | null | undefined) => {
    if (typeof v !== 'number') return <Box component="span" sx={{ color: 'text.secondary' }}>{unknown}</Box>;
    return compactNumbers && v >= 1000 ? <span title={full(v)}>{compact.format(v)}</span> : full(v);
  };
  // The name opens the columns where ticking is separate from it; a single choice keeps its row for choosing.
  const nameOpens = single ? undefined : onPreview;
  const previewButton = (item: TableListItem) => (
    <Tooltip title="Show columns">
      <IconButton aria-label={`Show the columns of ${item.name}`} onClick={() => onPreview?.(item.key)} sx={{ width: 44, height: 44 }}>
        <ColumnsIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );

  let body: ReactNode;
  if (lines) {
    const fact = { flexShrink: 0, color: 'text.secondary', textAlign: 'right', fontVariantNumeric: 'tabular-nums' } as const;
    const said = (v: number | null | undefined, one: string) => (typeof v === 'number' ? <>{count(v)} {v === 1 ? one : `${one}s`}</> : null);
    body = (
      <Box component="ul" role="list" aria-label={label} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {items.map((item) => (
          <Box
            component="li"
            key={item.key}
            onClick={rowClick(item.key)}
            sx={{ display: 'flex', alignItems: 'center', columnGap: 1, px: { xs: 0.5, sm: 1 }, minHeight: 48, cursor: 'pointer', borderTop: 1, borderColor: 'divider', '&:hover': { bgcolor: 'action.hover' } }}
          >
            {control(item)}
            <Box sx={{ flex: '1 1 0', minWidth: 0, display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
              <Typography component="span" variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere', minWidth: 0 }}>
                {item.name}
              </Typography>
              {item.type && <Chip size="small" variant="outlined" label={item.type} sx={{ color: 'text.secondary' }} />}
            </Box>
            <Typography component="span" variant="body2" sx={fact}>
              {said(item.rows, 'row') ?? unknown}
            </Typography>
            {showColumns && (
              <Typography component="span" variant="body2" sx={{ ...fact, minWidth: 96 }}>
                {said(item.columns, 'column')}
              </Typography>
            )}
            {onPreview && previewButton(item)}
          </Box>
        ))}
      </Box>
    );
  } else if (cards) {
    body = (
      <Box component="ul" aria-label={label} sx={{ listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
        {items.map((item) => {
          const known = typeof item.rows === 'number';
          const facts = [
            item.type,
            known ? `about ${compactNumbers ? compact.format(item.rows as number) : full(item.rows as number)} rows` : 'rows not known',
            showColumns && typeof item.columns === 'number' ? `${full(item.columns)} columns` : null,
          ].filter(Boolean);
          return (
            <Box
              component="li"
              key={item.key}
              onClick={rowClick(item.key)}
              sx={[
                { display: 'flex', alignItems: 'center', gap: 0.5, px: 0.5, py: 0.75, minHeight: 56, cursor: 'pointer', '& + &': { borderTop: 1, borderColor: 'divider' } },
                isSelected(item.key) && selectedRow,
              ]}
            >
              {control(item)}
              <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
                <Name item={item} />
                {item.source && showSource && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', overflowWrap: 'anywhere' }}>
                    {item.source.connection} · {item.source.path}
                  </Typography>
                )}
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  {facts.join(' · ')}
                </Typography>
              </Box>
              {onPreview && previewButton(item)}
            </Box>
          );
        })}
      </Box>
    );
  } else {
    const head = { typography: 'caption', color: 'text.secondary', whiteSpace: 'nowrap' } as const;
    body = (
      <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1 }}>
        <Table aria-label={label} sx={{ '& .MuiTableCell-root': { px: 1, py: 0.75 }, '& tbody tr:last-of-type > td': { borderBottom: 0 } }}>
          <TableHead>
            <TableRow sx={{ bgcolor: 'action.hover' }}>
              <TableCell sx={{ width: 52 }}>
                <Box component="span" sx={{ position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
                  {single ? 'Choose' : 'Select'}
                </Box>
              </TableCell>
              <TableCell sx={head}>Table</TableCell>
              {showSource && <TableCell sx={head}>Source</TableCell>}
              <TableCell sx={head}>Type</TableCell>
              <TableCell align="right" sx={head}>
                {single ? 'Estimated rows' : 'Rows'}
              </TableCell>
              {showColumns && (
                <TableCell align="right" sx={head}>
                  Columns
                </TableCell>
              )}
              {single && onPreview && <TableCell aria-label="Columns" sx={{ width: 60 }} />}
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((item) => (
              <TableRow
                key={item.key}
                hover
                selected={isSelected(item.key)}
                onClick={rowClick(item.key)}
                sx={[{ cursor: 'pointer' }, isSelected(item.key) && ((theme: Theme) => ({ '&&, &&:hover': selectedRow(theme) }))]}
              >
                <TableCell>{control(item)}</TableCell>
                <TableCell sx={{ minWidth: 172 }}>
                  <Name item={item} onPreview={nameOpens} />
                  {item.description !== undefined && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>
                      {item.description}
                    </Typography>
                  )}
                </TableCell>
                {showSource && (
                  <TableCell sx={{ minWidth: 112, overflowWrap: 'anywhere' }}>
                    <Typography variant="body2">{item.source?.connection}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {item.source?.path}
                    </Typography>
                  </TableCell>
                )}
                <TableCell>
                  <Chip size="small" variant="outlined" label={item.type} />
                </TableCell>
                <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  {count(item.rows)}
                </TableCell>
                {showColumns && (
                  <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                    {count(item.columns)}
                  </TableCell>
                )}
                {single && onPreview && <TableCell sx={{ width: 60 }}>{previewButton(item)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    );
  }

  if (!single) return body as JSX.Element;
  return (
    <RadioGroup aria-label={label} value={items.find((t) => isSelected(t.key))?.key ?? ''} onChange={(e) => onToggle(e.target.value)} sx={{ flexWrap: 'nowrap' }}>
      {body}
    </RadioGroup>
  );
}
