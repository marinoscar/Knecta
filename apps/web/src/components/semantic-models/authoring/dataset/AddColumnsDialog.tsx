/**
 * "Add from columns" (#623): the columns of the dataset's table that no field
 * reads yet, to tick. Read from the database catalog, no AI call and no data.
 *
 * A dataset whose source is a query (#673) has no table: its columns are
 * those its stored query returns, read by the API with a run of zero rows.
 * Only a stored dataset has them, so a new one is saved first.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, FormGroup, Typography } from '@mui/material';
import { getConnectionColumns } from '../../../../services/api';
import { getDatasetColumns } from '../../../../services/semanticModelDatasetColumns';
import { tablesErrorMessage, type Fragment } from '../../../../services/semanticModelAuthoring';
import type { ColumnInfo } from '../../../../types';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../../ui';
import { queryColumnsErrorMessage, resultColumns } from '../../queryColumns';
import { isQueryDataset } from './query/queryDataset';
import { sourceTable } from '../../review/datasetDocument';
import { columnsToAdd, fieldFromColumn, fieldNames } from './datasetDraft';
import type { ModelSource } from './modelSource';

export interface AddColumnsDialogProps {
  source: ModelSource;
  dataset: Fragment;
  /** The stored dataset: a dataset from a query reads the columns of its stored query through it. */
  stored?: { modelId: string; elementId: string };
  onAdd: (fields: Fragment[]) => void;
  onClose: () => void;
}

export function AddColumnsDialog({ source, dataset, stored, onAdd, onClose }: AddColumnsDialogProps) {
  const { isPhone } = useBreakpoint();
  const ofQuery = useMemo(() => isQueryDataset(dataset), [dataset]);
  const table = useMemo(() => (ofQuery ? null : sourceTable(dataset)), [dataset, ofQuery]);
  const modelId = stored?.modelId;
  const elementId = stored?.elementId;
  const primaryKey = useMemo(() => (Array.isArray(dataset.primary_key) ? dataset.primary_key.map(String) : []), [dataset]);
  const [columns, setColumns] = useState<ColumnInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<string[]>([]);

  const load = useCallback(async () => {
    if (ofQuery) {
      if (!modelId || !elementId) return;
      setError(null);
      setColumns(null);
      try {
        setColumns(resultColumns(await getDatasetColumns(modelId, elementId), primaryKey));
      } catch (err) {
        setError(queryColumnsErrorMessage(err));
      }
      return;
    }
    if (!table) return;
    setError(null);
    setColumns(null);
    try {
      setColumns(await getConnectionColumns(source.connectionId, source.databaseName, table.schema, table.table));
    } catch (err) {
      setError(tablesErrorMessage(err));
    }
  }, [source.connectionId, source.databaseName, table, ofQuery, modelId, elementId, primaryKey]);
  useEffect(() => void load(), [load]);

  const left = useMemo(() => (columns ? columnsToAdd(dataset, columns) : []), [columns, dataset]);
  const all = left.length > 0 && picked.length === left.length;

  const add = () => {
    const taken = fieldNames(dataset);
    const fields: Fragment[] = [];
    for (const c of left.filter((x) => picked.includes(x.name))) {
      const field = fieldFromColumn(c, taken);
      taken.push(String(field.name));
      fields.push(field);
    }
    onAdd(fields);
  };

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="add-columns-title">
      <DialogTitle id="add-columns-title">Add fields from columns</DialogTitle>
      <DialogContent>
        {ofQuery && !stored ? (
          <Typography variant="body2">Save the dataset first. Its columns are those its stored query returns.</Typography>
        ) : !ofQuery && !table ? (
          <Typography variant="body2">Fill in the source first, as database.schema.table.</Typography>
        ) : (
          <>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5, overflowWrap: 'anywhere' }}>
              {ofQuery
                ? 'Columns the stored query returns that no field reads yet. Knecta runs the query read-only for no rows, to learn their names and types. No AI call.'
                : `Columns of ${table!.schema}.${table!.table} that no field reads yet, from the database catalog. No AI call.`}
            </Typography>
            {error ? (
              <ErrorBanner error={error} onRetry={() => void load()} />
            ) : !columns ? (
              <ListSkeleton rows={5} />
            ) : left.length === 0 ? (
              <Typography variant="body2" role="status">
                {columns.length === 0 ? (ofQuery ? 'The query returns no column.' : 'The table was not found, or the connection may not read its columns.') : 'Every column already has a field.'}
              </Typography>
            ) : (
              <FormGroup>
                <FormControlLabel
                  sx={{ minHeight: 44, borderBottom: 1, borderColor: 'divider', mr: 0 }}
                  control={
                    <Checkbox checked={all} indeterminate={picked.length > 0 && !all} onChange={() => setPicked(all ? [] : left.map((c) => c.name))} sx={{ width: 44, height: 44 }} />
                  }
                  label={`All ${left.length.toLocaleString('en-US')} columns`}
                />
                {left.map((c) => (
                  <FormControlLabel
                    key={c.name}
                    sx={{ minHeight: 44, mr: 0 }}
                    control={
                      <Checkbox
                        checked={picked.includes(c.name)}
                        onChange={(e) => setPicked((p) => (e.target.checked ? [...p, c.name] : p.filter((x) => x !== c.name)))}
                        sx={{ width: 44, height: 44 }}
                      />
                    }
                    label={
                      <Box component="span" sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 1.5, minWidth: 0 }}>
                        <Box component="span" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                          {c.name}
                        </Box>
                        <Typography component="span" variant="body2" color="text.secondary">
                          {c.dataType}
                        </Typography>
                      </Box>
                    }
                  />
                ))}
              </FormGroup>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={add} disabled={picked.length === 0}>
          {picked.length === 0 ? 'Add fields' : `Add ${picked.length.toLocaleString('en-US')} ${picked.length === 1 ? 'field' : 'fields'}`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
