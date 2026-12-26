/** The dataset's own check result (#623): its table, and the columns its fields read. Names and counts only. */
import { Box, Typography } from '@mui/material';
import type { CheckElementResult } from '../../../../services/semanticModelAuthoring';
import { reasonSentence } from '../../review/reasonSentences';
import { queryReasonSentence } from '../../../../services/semanticModelDatasetQueries';
import { CheckResultCard } from '../EditorParts';
import { formatTime, useDisplayTimeZone } from '../../../../ui';

const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
const count = (v: number, one: string, many: string) => `${v.toLocaleString('en-US')} ${v === 1 ? one : many}`;

export interface DatasetCheckViewProps {
  result: CheckElementResult;
  checkedAt: Date | null;
  /** The dataset reads a query (#672): the check ran the query and proved the key. */
  query?: boolean;
}

export function DatasetCheckView({ result, checkedAt, query = false }: DatasetCheckViewProps) {
  const timeZone = useDisplayTimeZone();
  if (query) return <QueryDatasetCheck result={result} checkedAt={checkedAt} />;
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
    <CheckResultCard status={status} title={title} note={checkedAt ? `Checked at ${formatTime(checkedAt, { timeZone })}, read-only` : undefined}>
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

const QUERY_TITLE: Record<string, string> = {
  KEY_NOT_UNIQUE: 'The primary key is not unique',
  KEY_HAS_NULLS: 'The primary key has empty values',
  QUERY_NOT_READ_ONLY: 'The query does not only read',
  QUERY_TABLE_NOT_FOUND: 'A table of the query was not found',
  QUERY_FAILS: 'The query does not run',
  QUERY_COLUMN_MISSING: 'The result does not have every column the fields read',
  QUERY_TYPE_MISMATCH: 'A data type does not fit the result',
  PRIMARY_KEY_REQUIRED: 'The dataset has no primary key',
};

/** The check of a query dataset: the query ran read-only, its columns against the fields, and the key. Names and counts only. */
function QueryDatasetCheck({ result, checkedAt }: { result: CheckElementResult; checkedAt: Date | null }) {
  const timeZone = useDisplayTimeZone();
  const { check, warnings } = result;
  if (!check) return null;
  const { evidence, reasonCode, status } = check;
  const missing = Array.isArray(evidence.missingColumns) ? evidence.missingColumns.map(String) : [];
  const mismatched = Array.isArray(evidence.mismatched) ? (evidence.mismatched as Record<string, unknown>[]) : [];
  const key = Array.isArray(evidence.primaryKey) ? evidence.primaryKey.map(String) : [];
  const computed = n(evidence.computedFields);
  const title =
    status === 'passed' ? 'The query runs, and the primary key is unique' : status === 'inconclusive' ? 'The query could not be checked' : ((reasonCode && QUERY_TITLE[reasonCode]) ?? 'The check failed');
  return (
    <CheckResultCard status={status} title={title} note={checkedAt ? `Checked at ${formatTime(checkedAt, { timeZone })}, read-only` : undefined}>
      <Box sx={{ '& > p': { overflowWrap: 'anywhere' } }}>
        {status === 'passed' && (
          <Typography variant="body2">
            {count(n(evidence.fields), 'field', 'fields')} against {count(n(evidence.resultColumns), 'column', 'columns')} of the result
            {key.length > 0 ? `; no two rows share ${key.join(', ')}, and none is empty.` : '.'}
          </Typography>
        )}
        {status === 'failed' && <Typography variant="body2">{queryReasonSentence(reasonCode) ?? reasonSentence(reasonCode)}</Typography>}
        {missing.length > 0 && (
          <Typography variant="body2">
            Not in the result:{' '}
            <Box component="span" sx={{ fontFamily: 'monospace' }}>
              {missing.join(', ')}
            </Box>
          </Typography>
        )}
        {mismatched.map((m, i) => (
          <Typography variant="body2" key={i}>
            <Box component="span" sx={{ fontFamily: 'monospace' }}>
              {String(m.field ?? m.column ?? '')}
            </Box>
            : the field says {String(m.expected ?? 'one type')}, the result has {String(m.actual ?? 'another')}.
          </Typography>
        ))}
        {status === 'inconclusive' && <Typography variant="body2">{reasonSentence(reasonCode) ?? 'The connection could not be reached, or the check took too long. This is not a pass: check again.'}</Typography>}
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
