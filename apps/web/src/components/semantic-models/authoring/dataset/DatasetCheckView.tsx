/** The dataset's own check result (#623): its table, and the columns its fields read. Names and counts only. */
import { Box, Typography } from '@mui/material';
import type { CheckElementResult } from '../../../../services/semanticModelAuthoring';
import { reasonSentence } from '../../review/reasonSentences';
import { CheckResultCard } from '../EditorParts';

const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
const count = (v: number, one: string, many: string) => `${v.toLocaleString('en-US')} ${v === 1 ? one : many}`;

export interface DatasetCheckViewProps {
  result: CheckElementResult;
  checkedAt: Date | null;
}

export function DatasetCheckView({ result, checkedAt }: DatasetCheckViewProps) {
  const { check, warnings } = result;
  if (!check) return null;
  const { evidence, reasonCode, status } = check;
  const missing = Array.isArray(evidence.missingColumns) ? evidence.missingColumns.map(String) : [];
  const computed = n(evidence.computedFields);

  const title =
    status === 'passed'
      ? 'Table and columns found'
      : reasonCode === 'SOURCE_NOT_FOUND'
        ? 'The source was not found on the connection'
        : reasonCode === 'COLUMN_NOT_FOUND'
          ? `The table does not have ${missing.length === 1 ? 'a column a field reads' : 'every column the fields read'}`
          : 'The table could not be checked';
  return (
    <CheckResultCard status={status} title={title} note={checkedAt ? `Checked at ${checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}, read-only` : undefined}>
      <Box sx={{ '& > p': { overflowWrap: 'anywhere' } }}>
        {status === 'passed' && (
          <Typography variant="body2">
            {count(n(evidence.fields), 'field', 'fields')} against {count(n(evidence.tableColumns), 'column', 'columns')} of the table.
          </Typography>
        )}
        {reasonCode === 'SOURCE_NOT_FOUND' && <Typography variant="body2">Write it as database.schema.table. The connection has to be allowed to read the table.</Typography>}
        {missing.length > 0 && (
          <Typography variant="body2">
            Not in the table:{' '}
            <Box component="span" sx={{ fontFamily: 'monospace' }}>
              {missing.join(', ')}
            </Box>
          </Typography>
        )}
        {status === 'inconclusive' && <Typography variant="body2">{reasonSentence(reasonCode) ?? 'The database catalog could not be read.'}</Typography>}
        {computed > 0 && <Typography variant="body2">{count(computed, 'computed field has', 'computed fields have')} no column to look for.</Typography>}
        {warnings.map((w, i) => (
          <Typography variant="body2" key={i}>
            {w.message}
          </Typography>
        ))}
      </Box>
    </CheckResultCard>
  );
}
