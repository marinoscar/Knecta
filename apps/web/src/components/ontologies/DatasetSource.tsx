/**
 * The source of a dataset in the ontology graph and the join graph (#674): a
 * table by its name, or, for a dataset built from a query, the Query chip and
 * the tables the query reads. The query itself is in the semantic model and is
 * never shown here.
 */
import { Box, Typography } from '@mui/material';
import { QueryChip, ReadsChips } from '../semantic-models/authoring/dataset/query/QueryParts';
import { parseColumns } from './graph/graphModel';

/** `sources`: the keys of the connections a query reads, when it reads two or more (#676); left out otherwise. */
export type DatasetSourceInfo = { kind: 'query'; tables: string[]; sources?: string[] } | { kind: 'table'; source: string };

/**
 * What a Dataset node says about its source; null when it says nothing. A
 * query dataset has an empty `source`, `sourceKind: 'query'` and `sourceTables`
 * (an array, or its JSON text as the graph stores lists).
 */
export function datasetSourceOf(properties: Record<string, unknown> | null | undefined): DatasetSourceInfo | null {
  if (properties?.sourceKind === 'query') {
    // #676: a query over several connections names each of them; one key says nothing new
    const keys = [...new Set(parseColumns(properties.sourceKeys))];
    return { kind: 'query', tables: [...new Set(parseColumns(properties.sourceTables))], ...(keys.length > 1 ? { sources: keys } : {}) };
  }
  const source = typeof properties?.source === 'string' ? properties.source.trim() : '';
  return source ? { kind: 'table', source } : null;
}

/**
 * The "Source" row of a dataset's details. Renders nothing when the node names
 * no source. `sourceNames` gives the connection name of a source key, where
 * the screen knows it; a key without a name is shown as it is.
 */
export function DatasetSource({ properties, sourceNames = {} }: { properties: Record<string, unknown> | null | undefined; sourceNames?: Record<string, string> }) {
  const info = datasetSourceOf(properties);
  if (!info) return null;
  const several = info.kind === 'query' && info.sources ? info.sources.map((key) => sourceNames[key] ?? key) : null;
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
          {several && (
            <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
              Connections: {several.join(' + ')}
            </Typography>
          )}
          <Typography variant="caption" color="text.secondary">
            {several
              ? 'Built from a query over several connections. Knecta reads each table on its own connection and joins the rows itself. The query is in the semantic model.'
              : info.tables.length > 0 ? 'Built from a query, not a table. The query is in the semantic model.' : 'Built from a query, not a table. The tables it reads are not recorded.'}
          </Typography>
        </Box>
      )}
    </Box>
  );
}
