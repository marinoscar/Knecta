import {
  Box,
  Typography,
  Chip,
  TableContainer,
  Table,
  TableHead,
  TableRow,
  TableCell,
  TableBody,
  Paper,
  Divider,
  Alert,
  CircularProgress,
} from '@mui/material';

export interface TablePreviewEntry {
  tableName: string;
  /** The sheet of an Excel file it comes from. */
  sheetName?: string;
  /** Absent while they are not known: still loading, or `error`. */
  columns?: Array<{ name: string; type: string }>;
  /** Why the columns could not be read. */
  error?: string;
  sampleRows: unknown[][];
  estimatedRowCount?: number;
}

interface ImportPreviewProps {
  tables: TablePreviewEntry[];
}

function getTypeColor(type: string): 'default' | 'primary' | 'secondary' | 'info' | 'success' | 'warning' {
  const lower = type.toLowerCase();
  if (lower.includes('int') || lower.includes('float') || lower.includes('double') || lower.includes('decimal')) return 'primary';
  if (lower.includes('bool')) return 'warning';
  if (lower.includes('date') || lower.includes('time')) return 'info';
  if (lower.includes('varchar') || lower.includes('text') || lower.includes('string')) return 'default';
  return 'default';
}

const counted = (count: number, one: string) => `${count.toLocaleString()} ${one}${count === 1 ? '' : 's'}`;

export function ImportPreview({ tables }: ImportPreviewProps) {
  if (tables.length === 0) {
    return (
      <Box sx={{ p: 3, textAlign: 'center' }}>
        <Typography color="text.secondary">No tables to preview</Typography>
      </Box>
    );
  }

  return (
    <Box>
      {tables.map((table, idx) => (
        <Box key={idx} role="group" aria-label={table.tableName} sx={{ mb: idx < tables.length - 1 ? 4 : 0 }}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 0.5, mb: 1 }}>
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="h6" sx={{ overflowWrap: 'anywhere' }}>{table.tableName}</Typography>
              {table.sheetName && (
                <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  From sheet “{table.sheetName}”
                </Typography>
              )}
            </Box>
            {!!table.columns?.length && (
              <Chip label={counted(table.columns.length, 'column')} size="small" variant="outlined" />
            )}
            {!!table.columns?.length && table.estimatedRowCount != null && (
              <Chip
                label={`~${counted(table.estimatedRowCount, 'row')}`}
                size="small"
                variant="outlined"
              />
            )}
          </Box>

          {table.error ? (
            <Alert severity="warning">The columns could not be shown: {table.error}</Alert>
          ) : !table.columns ? (
            <Box role="status" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <CircularProgress size={20} aria-hidden />
              <Typography variant="body2" color="text.secondary">
                Loading the columns…
              </Typography>
            </Box>
          ) : (
            table.columns.length === 0 && (
              <Alert severity="info">No data here, so this sheet will be left out of the import.</Alert>
            )
          )}

          {/* Column chips */}
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, mb: 2 }}>
            {table.columns?.map((col, colIdx) => (
              <Chip
                key={colIdx}
                label={`${col.name}: ${col.type}`}
                size="small"
                color={getTypeColor(col.type)}
                variant="outlined"
                sx={{ fontFamily: 'monospace', fontSize: '0.7rem' }}
              />
            ))}
          </Box>

          {/* Sample rows */}
          {table.sampleRows.length > 0 && (
            <>
              <Typography variant="caption" color="text.secondary" sx={{ mb: 1, display: 'block' }}>
                Sample data (first {counted(table.sampleRows.length, 'row')})
              </Typography>
              <TableContainer
                component={Paper}
                variant="outlined"
                sx={{ maxHeight: 300, overflow: 'auto' }}
              >
                <Table size="small" stickyHeader>
                  <TableHead>
                    <TableRow>
                      {table.columns?.map((col, colIdx) => (
                        <TableCell key={colIdx} sx={{ fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                          {col.name}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {table.sampleRows.slice(0, 20).map((row, rowIdx) => (
                      <TableRow key={rowIdx} hover>
                        {(row as unknown[]).map((cell, cellIdx) => (
                          <TableCell
                            key={cellIdx}
                            sx={{ maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                          >
                            {String(cell ?? '')}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </>
          )}

          {idx < tables.length - 1 && <Divider sx={{ mt: 3 }} />}
        </Box>
      ))}
    </Box>
  );
}
