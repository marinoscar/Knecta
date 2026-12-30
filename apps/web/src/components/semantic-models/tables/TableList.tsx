/**
 * The rows of a table picker, one table each: a table on a wide screen, cards
 * on a narrow one. One of them is chosen (the dataset editor). It renders the
 * page it is given and nothing else.
 */
import { type MouseEvent, type ReactNode } from 'react';
import { Box, Chip, IconButton, Radio, RadioGroup, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tooltip, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { ViewColumnOutlined as ColumnsIcon } from '@mui/icons-material';

export interface TableListItem {
  key: string;
  name: string;
  /** "Table", "View", "Files". */
  type: string;
  description?: string;
  /** Undefined or null: the source does not report it. */
  rows?: number | null;
}

export interface TableListProps {
  items: readonly TableListItem[];
  /** The list's accessible name. */
  label: string;
  isSelected: (key: string) => boolean;
  onToggle: (key: string) => void;
  /** Opens the columns of a table. */
  onPreview?: (key: string) => void;
  /** Cards in place of the table (a narrow screen). */
  cards?: boolean;
}

const full = (v: number) => v.toLocaleString('en-US');

const selectedRow = (theme: Theme) => ({
  bgcolor: alpha(theme.palette.primary.main, 0.14),
  boxShadow: `inset 3px 0 0 ${theme.palette.primary.main}`,
});

/** A control inside the row handles its own click. */
const fromControl = (e: MouseEvent) => (e.target as Element).closest('input, button, a') !== null;

function Name({ item }: { item: TableListItem }) {
  return (
    <Typography component="span" variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'anywhere' }}>
      {item.name}
    </Typography>
  );
}

export function TableList({ items, label, isSelected, onToggle, onPreview, cards }: TableListProps) {
  const rowClick = (key: string) => (e: MouseEvent) => {
    if (!fromControl(e)) onToggle(key);
  };
  const control = (item: TableListItem) => <Radio value={item.key} inputProps={{ 'aria-label': item.name }} sx={{ width: 44, height: 44 }} />;
  const previewButton = (item: TableListItem) => (
    <Tooltip title="Show columns">
      <IconButton aria-label={`Show the columns of ${item.name}`} onClick={() => onPreview?.(item.key)} sx={{ width: 44, height: 44 }}>
        <ColumnsIcon fontSize="small" />
      </IconButton>
    </Tooltip>
  );

  let body: ReactNode;
  if (cards) {
    body = (
      <Box component="ul" aria-label={label} sx={{ listStyle: 'none', m: 0, p: 0, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
        {items.map((item) => {
          const facts = [item.type, typeof item.rows === 'number' ? `about ${full(item.rows)} rows` : 'rows not known'];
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
                  Choose
                </Box>
              </TableCell>
              <TableCell sx={head}>Table</TableCell>
              <TableCell sx={head}>Type</TableCell>
              <TableCell align="right" sx={head}>
                Estimated rows
              </TableCell>
              {onPreview && <TableCell aria-label="Columns" sx={{ width: 60 }} />}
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
                  <Name item={item} />
                  {item.description !== undefined && (
                    <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere' }}>
                      {item.description}
                    </Typography>
                  )}
                </TableCell>
                <TableCell>
                  <Chip size="small" variant="outlined" label={item.type} />
                </TableCell>
                <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>
                  {typeof item.rows === 'number' ? (
                    full(item.rows)
                  ) : (
                    <Box component="span" sx={{ color: 'text.secondary' }}>
                      Not known
                    </Box>
                  )}
                </TableCell>
                {onPreview && <TableCell sx={{ width: 60 }}>{previewButton(item)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    );
  }

  return (
    <RadioGroup aria-label={label} value={items.find((t) => isSelected(t.key))?.key ?? ''} onChange={(e) => onToggle(e.target.value)} sx={{ flexWrap: 'nowrap' }}>
      {body}
    </RadioGroup>
  );
}
