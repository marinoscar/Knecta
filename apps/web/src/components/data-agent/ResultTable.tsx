import { useMemo, useState, type KeyboardEvent } from 'react';
import {
  Box,
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TableSortLabel,
  Tooltip,
  Typography,
} from '@mui/material';
import { ContentCopy as CopyIcon, DownloadOutlined as DownloadIcon } from '@mui/icons-material';
import type { ResultCell, ResultColumn } from '../../types';
import { exactValueOf } from '../../ui/numberFormat';
import { alignsRight, cellText, columnFormat, displayLabel, downloadBlob, fileNameFrom, sortRows, toCsv, toTsv, type SortDirection } from './answerCard';

interface ResultTableProps {
  columns: ResultColumn[];
  /** The rows held on the message (at most 100). */
  rows: ResultCell[][];
  /** Rows the query returned. */
  rowCount: number;
  /** The query stopped at its row cap: more rows may exist. */
  truncated?: boolean;
  /** Names the downloaded file. */
  title?: string;
}

const tabular = { fontVariantNumeric: 'tabular-nums' } as const;

function rowsText(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'row' : 'rows'}`;
}

/**
 * The result table of a data answer (DA4.21, #355), from the step's stored
 * rows, not from the Markdown the model wrote. Headers show the field's
 * business label with the column name in a tooltip; a click sorts. Copy and
 * Download CSV give the rows held on the message.
 */
export function ResultTable({ columns, rows, rowCount, truncated, title }: ResultTableProps) {
  const [sort, setSort] = useState<{ column: number; direction: SortDirection } | null>(null);
  const [copied, setCopied] = useState(false);
  // One format per column, from all the stored rows
  const formats = useMemo(
    () => columns.map((column, i) => columnFormat(column, rows.map((row) => row[i] ?? null))),
    [columns, rows],
  );
  // Cells with an exact value share one tab stop; arrows move between them
  const [focusCell, setFocusCell] = useState<string | null>(null);
  const sorted = useMemo(
    () => (sort ? sortRows(rows, sort.column, columns[sort.column]?.type ?? 'string', sort.direction) : rows),
    [rows, columns, sort],
  );

  // `row:column` of every cell that has an exact value, in reading order
  const exactCells = useMemo(
    () =>
      sorted.flatMap((row, r) =>
        columns.flatMap((_, c) => {
          const format = formats[c];
          return format && exactValueOf(row[c] ?? null, format) !== null ? [`${r}:${c}`] : [];
        }),
      ),
    [sorted, columns, formats],
  );
  const tabCell = focusCell && exactCells.includes(focusCell) ? focusCell : exactCells[0];

  const handleCellKey = (event: KeyboardEvent<HTMLElement>, key: string) => {
    const [row, column] = key.split(':').map(Number);
    const at = exactCells.indexOf(key);
    let next: string | undefined;
    if (event.key === 'ArrowRight') next = exactCells[at + 1];
    else if (event.key === 'ArrowLeft') next = exactCells[at - 1];
    else if (event.key === 'ArrowDown') next = exactCells.find((k) => k.endsWith(`:${column}`) && Number(k.split(':')[0]) > row);
    else if (event.key === 'ArrowUp') next = [...exactCells].reverse().find((k) => k.endsWith(`:${column}`) && Number(k.split(':')[0]) < row);
    else return;
    event.preventDefault();
    if (next) event.currentTarget.closest('table')?.querySelector<HTMLElement>(`[data-exact="${next}"]`)?.focus();
  };

  const handleSort = (index: number) => {
    setSort((current) => {
      if (current?.column !== index) return { column: index, direction: columns[index]?.type === 'string' ? 'asc' : 'desc' };
      return { column: index, direction: current.direction === 'asc' ? 'desc' : 'asc' };
    });
  };

  const handleCopy = () => {
    // Written inside the click handler: browsers allow the clipboard only during a user gesture
    void navigator.clipboard?.writeText(toTsv(columns, sorted)).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  const handleDownload = () => {
    const blob = new Blob([`\uFEFF${toCsv(columns, sorted)}`], { type: 'text/csv;charset=utf-8' });
    downloadBlob(blob, `${fileNameFrom(title, 'result')}.csv`);
  };

  const partial = rowCount > rows.length;
  const note = [
    rowsText(rowCount),
    partial ? `showing the first ${rows.length.toLocaleString()}; Copy and Download CSV give these ${rows.length.toLocaleString()}` : null,
    truncated ? 'the query stopped at its row limit, so there may be more' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Box component="section" aria-label="Result table" data-testid="result-table" sx={{ mt: 2 }}>
      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
        <TableContainer sx={{ maxHeight: 440, overflow: 'auto' }}>
          <Table size="small" stickyHeader aria-label={title ? `${title}: result` : 'Result'}>
            <TableHead>
              <TableRow>
                {columns.map((column, i) => {
                  const numeric = alignsRight(column, formats[i]);
                  const active = sort?.column === i;
                  return (
                    <TableCell
                      key={`${column.name}-${i}`}
                      align={numeric ? 'right' : 'left'}
                      sortDirection={active ? sort!.direction : false}
                      sx={{
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        // Fixed first column; the sticky header keeps its own background
                        ...(i === 0 ? { position: 'sticky', left: 0, zIndex: 3 } : {}),
                      }}
                    >
                      <Tooltip title={column.name} placement="top" describeChild>
                        <TableSortLabel
                          active={active}
                          direction={active ? sort!.direction : 'asc'}
                          onClick={() => handleSort(i)}
                          sx={{ minHeight: 44, flexDirection: numeric ? 'row-reverse' : 'row' }}
                        >
                          {displayLabel(column)}
                        </TableSortLabel>
                      </Tooltip>
                    </TableCell>
                  );
                })}
              </TableRow>
            </TableHead>
            <TableBody>
              {sorted.map((row, r) => (
                <TableRow key={r}>
                  {columns.map((column, c) => {
                    const value = row[c] ?? null;
                    const format = formats[c];
                    const numeric = alignsRight(column, format);
                    const text = value === null ? '—' : cellText(value, column, format);
                    const exact = format ? exactValueOf(value, format) : null;
                    const key = `${r}:${c}`;
                    const cell = (
                      <TableCell
                        key={c}
                        align={numeric ? 'right' : 'left'}
                        {...(exact !== null
                          ? {
                              'aria-label': `${text}, exact value ${exact}`,
                              'data-exact': key,
                              tabIndex: key === tabCell ? 0 : -1,
                              onFocus: () => setFocusCell(key),
                              onKeyDown: (event: KeyboardEvent<HTMLElement>) => handleCellKey(event, key),
                            }
                          : {})}
                        sx={{
                          ...(column.type === 'number' ? tabular : {}),
                          ...(value === null ? { color: 'text.disabled' } : {}),
                          ...(c === 0
                            ? { position: 'sticky', left: 0, zIndex: 1, bgcolor: 'background.paper', fontWeight: 500 }
                            : {}),
                          ...(exact !== null
                            ? { '&:focus-visible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 } }
                            : {}),
                        }}
                      >
                        {text}
                      </TableCell>
                    );
                    return exact === null ? (
                      cell
                    ) : (
                      <Tooltip key={c} title={exact} placement="top">
                        {cell}
                      </Tooltip>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      </Box>
      <Box sx={{ mt: 1, display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flex: '1 1 200px' }} data-testid="result-table-note">
          {note}
        </Typography>
        <Button variant="outlined" size="small" startIcon={<CopyIcon />} onClick={handleCopy} sx={{ minHeight: 44 }}>
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button variant="outlined" size="small" startIcon={<DownloadIcon />} onClick={handleDownload} sx={{ minHeight: 44 }}>
          Download CSV
        </Button>
      </Box>
    </Box>
  );
}
