/** The columns of one table, read from the catalog when it opens. Names and types, never a data value. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, Chip, Drawer, IconButton, Typography } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import { catalogErrorMessage, listCatalogColumns, schemaLabel } from '../../../services/catalog';
import type { ColumnInfo, TableReference } from '../../../types';
import { ErrorBanner, ListSkeleton } from '../../../ui';

export interface ColumnPreviewProps {
  /** The table to show; null closes the drawer. */
  table: (TableReference & { connectionName: string; description?: string }) | null;
  onClose: () => void;
  /** The drawer's one action, for example "Select this table". */
  action?: { label: string; onClick: () => void; disabled?: boolean };
}

export function ColumnPreviewDrawer({ table, onClose, action }: ColumnPreviewProps) {
  const [columns, setColumns] = useState<ColumnInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  // The names decide, not the object: a parent that renders again must not ask again.
  const key = table ? JSON.stringify([table.connectionId, table.database, table.schema, table.table]) : null;

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setColumns(null);
    setError(null);
    if (!key) return;
    const [connectionId, database, schema, name] = JSON.parse(key) as string[];
    try {
      const answer = await listCatalogColumns({ connectionId, database, schema, table: name });
      if (mine === seq.current) setColumns(answer);
    } catch (err) {
      if (mine === seq.current) setError(catalogErrorMessage(err));
    }
  }, [key]);
  useEffect(() => {
    void load();
    return () => {
      seq.current += 1;
    };
  }, [load]);

  return (
    <Drawer
      anchor="right"
      open={table !== null}
      onClose={onClose}
      // Above a dialog too: the dataset editor's picker is one
      sx={{ zIndex: (theme) => theme.zIndex.modal + 1 }}
      PaperProps={{ role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'column-preview-title', sx: { width: { xs: '100%', sm: 440 }, display: 'flex', flexDirection: 'column' } }}
    >
      {table && (
        <>
          <Box component="header" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, p: 2, borderBottom: 1, borderColor: 'divider' }}>
            <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
              <Typography id="column-preview-title" component="h2" variant="h6" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                {table.table}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {table.connectionName} · {table.database} / {schemaLabel(table.schema)}
              </Typography>
              {table.description && (
                <Typography variant="body2" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
                  {table.description}
                </Typography>
              )}
            </Box>
            <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44 }}>
              <CloseIcon />
            </IconButton>
          </Box>
          <Box sx={{ flex: '1 1 auto', overflowY: 'auto', p: 2 }}>
            {error ? (
              <ErrorBanner error={error} onRetry={() => void load()} retryLabel="Try again" />
            ) : !columns ? (
              <ListSkeleton rows={6} />
            ) : (
              <>
                <Typography variant="body2" color="text.secondary" role="status" sx={{ mb: 1 }}>
                  {columns.length === 0 ? 'The source reports no columns for this table.' : `${columns.length.toLocaleString('en-US')} ${columns.length === 1 ? 'column' : 'columns'}`}
                </Typography>
                <Box component="ul" aria-label="Columns" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                  {columns.map((c) => (
                    <Box component="li" key={c.name} sx={{ py: 1, borderTop: 1, borderColor: 'divider' }}>
                      <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
                        <Typography variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600, flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>
                          {c.name}
                        </Typography>
                        {c.isPrimaryKey && <Chip size="small" variant="outlined" label="Primary key" />}
                        <Typography variant="body2" color="text.secondary">
                          {c.nativeType || c.dataType}
                          {c.isNullable ? '' : ', required'}
                        </Typography>
                      </Box>
                      {c.comment && (
                        <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                          {c.comment}
                        </Typography>
                      )}
                    </Box>
                  ))}
                </Box>
              </>
            )}
          </Box>
          {action && (
            <Box sx={{ p: 2, borderTop: 1, borderColor: 'divider' }}>
              <Button fullWidth variant="contained" disabled={action.disabled} onClick={action.onClick} sx={{ minHeight: 44 }}>
                {action.label}
              </Button>
            </Box>
          )}
        </>
      )}
    </Drawer>
  );
}
