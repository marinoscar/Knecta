import { useMemo, useState } from 'react';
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
import { cellText, displayLabel, downloadBlob, fileNameFrom, sortRows, toCsv, toTsv, type SortDirection } from './answerCard';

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
  const sorted = useMemo(
    () => (sort ? sortRows(rows, sort.column, columns[sort.column]?.type ?? 'string', sort.direction) : rows),
    [rows, columns, sort],
  );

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
                  const numeric = column.type === 'number';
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
                    const numeric = column.type === 'number';
                    return (
                      <TableCell
                        key={c}
                        align={numeric ? 'right' : 'left'}
                        sx={{
                          ...(numeric ? tabular : {}),
                          ...(value === null ? { color: 'text.disabled' } : {}),
                          ...(c === 0
                            ? { position: 'sticky', left: 0, zIndex: 1, bgcolor: 'background.paper', fontWeight: 500 }
                            : {}),
                        }}
                      >
                        {value === null ? '—' : cellText(value, column.type)}
                      </TableCell>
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
