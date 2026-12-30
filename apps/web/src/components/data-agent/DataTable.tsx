import { useEffect, useRef, useState } from 'react';
import {
  Box,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  useTheme,
  type TableCellProps,
} from '@mui/material';

interface TableComponentProps {
  children?: React.ReactNode;
}

/** A cell of a result table may state its side; a Markdown table passes none. */
interface CellProps extends TableComponentProps {
  align?: TableCellProps['align'] | 'char';
}

function DataTable({ children }: TableComponentProps) {
  const tableRef = useRef<HTMLDivElement>(null);
  const [rowCount, setRowCount] = useState(0);

  useEffect(() => {
    if (tableRef.current) {
      const rows = tableRef.current.querySelectorAll('tbody tr');
      setRowCount(rows.length);
    }
  }, [children]);

  return (
    <Box
      sx={{
        my: 2,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        // A wide result scrolls inside its own box, never the page (#357)
        maxWidth: '100%',
        minWidth: 0,
      }}
    >
      <TableContainer
        ref={tableRef}
        // Focusable, so a keyboard can scroll a wide table
        tabIndex={0}
        role="group"
        aria-label="Result table"
        data-testid="result-table-scroll"
        sx={{
          maxHeight: 400,
          maxWidth: '100%',
          overflowX: 'auto',
          overflowY: 'auto',
          '&:focus-visible': { outline: 2, outlineStyle: 'solid', outlineColor: 'primary.main', outlineOffset: -2 },
        }}
      >
        <Table stickyHeader size="small">
          {children}
        </Table>
      </TableContainer>
      {rowCount > 0 && (
        <Box
          sx={{
            px: 1.5,
            py: 0.5,
            fontFamily: '"Roboto Mono", "Consolas", "Courier New", monospace',
            fontSize: '0.7rem',
            color: 'text.secondary',
            bgcolor: (theme) =>
              theme.palette.mode === 'light'
                ? 'grey.50'
                : 'grey.900',
            borderTop: 1,
            borderColor: 'divider',
          }}
        >
          {rowCount === 1 ? '1 row' : `${rowCount} rows`}
        </Box>
      )}
    </Box>
  );
}

function DataTableHead({ children }: TableComponentProps) {
  return <TableHead>{children}</TableHead>;
}

function DataTableBody({ children }: TableComponentProps) {
  return (
    <TableBody
      sx={{
        '& tr:nth-of-type(odd)': {
          bgcolor: 'action.hover',
        },
      }}
    >
      {children}
    </TableBody>
  );
}

function DataTableRow({ children }: TableComponentProps) {
  return <TableRow hover>{children}</TableRow>;
}

function DataTableHeaderCell({ children, align }: CellProps) {
  const theme = useTheme();

  return (
    <TableCell
      align={align === 'char' ? undefined : align}
      sx={{
        fontWeight: 'bold',
        fontSize: '0.75rem',
        fontFamily: '"Roboto Mono", "Consolas", "Courier New", monospace',
        whiteSpace: 'nowrap',
        bgcolor: theme.palette.mode === 'light' ? 'grey.100' : 'grey.900',
        borderBottom: 2,
        borderColor: 'divider',
        py: 0.75,
        px: 1,
      }}
    >
      {children}
    </TableCell>
  );
}

function DataTableCell({ children, align }: CellProps) {
  return (
    <TableCell
      align={align === 'char' ? undefined : align}
      sx={{
        fontFamily: '"Roboto Mono", "Consolas", "Courier New", monospace',
        fontSize: '0.75rem',
        py: 0.5,
        px: 1,
        whiteSpace: 'nowrap',
        maxWidth: 300,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}
    >
      {children}
    </TableCell>
  );
}

export function getDataTableComponents() {
  return {
    table: DataTable,
    thead: DataTableHead,
    tbody: DataTableBody,
    tr: DataTableRow,
    th: DataTableHeaderCell,
    td: DataTableCell,
  };
}
