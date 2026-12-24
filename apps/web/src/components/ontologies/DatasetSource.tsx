/**
 * The source of a dataset in the ontology graph and the join graph (#674): a
 * table by its name, or, for a dataset built from a query, the Query chip and
 * the tables the query reads. The query itself is in the semantic model and is
 * never shown here.
 */
import { Box, Typography } from '@mui/material';
import { QueryChip, ReadsChips } from '../semantic-models/authoring/dataset/query/QueryParts';
import { parseColumns } from './graph/graphModel';

export type DatasetSourceInfo = { kind: 'query'; tables: string[] } | { kind: 'table'; source: string };

/**
 * What a Dataset node says about its source; null when it says nothing. A
 * query dataset has an empty `source`, `sourceKind: 'query'` and `sourceTables`
 * (an array, or its JSON text as the graph stores lists).
 */
export function datasetSourceOf(properties: Record<string, unknown> | null | undefined): DatasetSourceInfo | null {
  if (properties?.sourceKind === 'query') return { kind: 'query', tables: [...new Set(parseColumns(properties.sourceTables))] };
  const source = typeof properties?.source === 'string' ? properties.source.trim() : '';
  return source ? { kind: 'table', source } : null;
}

/** The "Source" row of a dataset's details. Renders nothing when the node names no source. */
export function DatasetSource({ properties }: { properties: Record<string, unknown> | null | undefined }) {
  const info = datasetSourceOf(properties);
  if (!info) return null;
  return (
    <Box data-testid="dataset-source" sx={{ minWidth: 0 }}>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
        Source
      </Typography>
      {info.kind === 'table' ? (
        <Typography variant="body2" sx={{ fontFamily: 'monospace', fontSize: '0.875rem', overflowWrap: 'anywhere' }}>
          {info.source}
        </Typography>
      ) : (
        <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.75, mt: 0.5, minWidth: 0 }}>
          <QueryChip />
          <ReadsChips tables={info.tables} />
          <Typography variant="caption" color="text.secondary">
            {info.tables.length > 0 ? 'Built from a query, not a table. The query is in the semantic model.' : 'Built from a query, not a table. The tables it reads are not recorded.'}
          </Typography>
        </Box>
      )}
    </Box>
  );
}
