/** What a table holds, shown before it is chosen (OSL.2): its fields, keys first, and the tables it is joined to. */
import { VpnKeyOutlined as KeyIcon } from '@mui/icons-material';
import { Box, Chip, Skeleton, Typography } from '@mui/material';
import { load } from 'js-yaml';

import type { GraphNode, OntologyGraphDataset } from '../../../types';
import { ErrorBanner } from '../../../ui';
import { MONO_FONT } from '../business/businessGraphStyle';
import { knectaValue } from '../../semantic-models/review/datasetDocument';
import { parseColumns } from '../graph/graphModel';
import { countOf } from './connectText';
import { FromQueryChip } from './FromQueryChip';

const FIELDS_SHOWN = 8;
const mono = { fontFamily: MONO_FONT, overflowWrap: 'anywhere' } as const;

const nameOf = (node: GraphNode) => String(node.properties?.name ?? '') || node.name;

/** As the semantic model says it; nothing when it does not. */
function typeOf(node: GraphNode): string {
  const yaml = node.properties?.yaml;
  if (typeof yaml !== 'string') return '';
  try {
    const type = knectaValue(load(yaml), 'data_type');
    return typeof type === 'string' ? type : '';
  } catch {
    return '';
  }
}

export interface PreviewState {
  data: OntologyGraphDataset | null;
  error: string | null;
}

export interface TablePreviewProps {
  name: string;
  connection: string | null;
  fromQuery: boolean;
  /** Why it was suggested; empty for another table. */
  reason: string;
  /** Null while it is read. */
  state: PreviewState | undefined;
  onRetry: () => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
}

export function TablePreview({ name, connection, fromQuery, reason, state, onRetry, headingRef }: TablePreviewProps) {
  const data = state?.data;
  const keys = data ? parseColumns(data.dataset.properties?.primaryKey) : [];
  const all = data?.fields ?? [];
  const keyed = keys.flatMap((k) => all.filter((f) => nameOf(f) === k));
  const fields = [...keyed, ...all.filter((f) => !keyed.includes(f))];
  const more = fields.length - FIELDS_SHOWN;
  const joined = data ? [...new Set(data.related.map(nameOf))] : [];

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography ref={headingRef} tabIndex={-1} variant="h6" component="h3" sx={{ ...mono, outline: 'none' }}>
        {name}
      </Typography>
      {(connection || fromQuery) && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 0.5 }}>
          {connection && (
            <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
              {connection}
            </Typography>
          )}
          {fromQuery && <FromQueryChip />}
        </Box>
      )}
      {reason && (
        <Typography variant="body2" sx={{ mt: 1.5, overflowWrap: 'anywhere' }}>
          {reason}
        </Typography>
      )}
      {state?.error ? (
        <Box sx={{ mt: 2 }}>
          <ErrorBanner error={state.error} onRetry={onRetry} />
        </Box>
      ) : !data ? (
        <Box role="status" aria-label="Reading the table" sx={{ mt: 2 }}>
          <Skeleton height={36} />
          <Skeleton height={36} />
          <Skeleton height={36} />
        </Box>
      ) : (
        <>
          <Typography variant="subtitle2" component="h4" sx={{ mt: 2 }}>
            Fields
          </Typography>
          <Box component="ul" aria-label={`Fields of ${name}`} sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {fields.slice(0, FIELDS_SHOWN).map((f) => (
              <Box component="li" key={f.id} sx={{ display: 'flex', alignItems: 'baseline', gap: 1, py: 0.75, borderBottom: 1, borderColor: 'divider' }}>
                <Typography component="span" variant="body2" sx={{ ...mono, minWidth: 0 }}>
                  {nameOf(f)}
                </Typography>
                {keys.includes(nameOf(f)) && (
                  <Typography component="span" variant="caption" color="secondary" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
                    <KeyIcon sx={{ fontSize: 14, alignSelf: 'center' }} aria-hidden />
                    key
                  </Typography>
                )}
                <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 'auto', pl: 1 }}>
                  {typeOf(f)}
                </Typography>
              </Box>
            ))}
          </Box>
          {more > 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>
              and {countOf(more, 'more field')}
            </Typography>
          )}
          <Typography variant="subtitle2" component="h4" sx={{ mt: 2, mb: 1 }}>
            Joined to
          </Typography>
          {joined.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              No other table
            </Typography>
          ) : (
            <Box component="ul" aria-label={`Tables joined to ${name}`} sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexWrap: 'wrap', gap: 1 }}>
              {joined.map((other) => (
                <Box component="li" key={other} sx={{ maxWidth: '100%' }}>
                  <Chip size="small" label={other} sx={{ fontFamily: MONO_FONT, maxWidth: '100%' }} />
                </Box>
              ))}
            </Box>
          )}
        </>
      )}
    </Box>
  );
}
