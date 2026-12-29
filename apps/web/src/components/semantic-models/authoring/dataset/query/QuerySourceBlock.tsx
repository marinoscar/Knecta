/**
 * The Source of a query dataset in the dataset editor (#672, mock 06): the
 * query, read-only, with "Test query" and "Edit query".
 *
 * A test here shows its rows in this component's state only; they are
 * dropped when the query changes and gone when the editor closes.
 *
 * The result is below the query, often out of view: its outcome is said under
 * the buttons, and the result is scrolled into view when the test ends (#951).
 */
import { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Typography } from '@mui/material';
import { Edit as EditIcon, PlayArrow as TestIcon } from '@mui/icons-material';
import { queryTestErrorMessage, testDatasetQuery, type QueryTestResult } from '../../../../../services/semanticModelDatasetQueries';
import { SqlCodeEditor, StatusChip } from '../../../../../ui';
import { isNewToModel, querySourceBody, readsSeveral, sourceLabel, sourceNamesByKey, sourcesOfQuery, type ModelSource } from '../modelSource';
import { QueryChip, ReadOnlyChip, ReadsChips } from './QueryParts';
import { QueryTestPanel } from './QueryTestPanel';
import { originOf, type QueryOrigin } from './queryDataset';
import { TEST_OUTCOME, testCounts } from './queryProblems';

export interface QuerySourceBlockProps {
  modelId: string;
  sql: string;
  /** `database.schema.table` of the tables the query reads, as far as known. */
  reads: string[];
  /** Null when the connection is gone: the query cannot be run. */
  source: ModelSource | null;
  /** No buttons (a reader, or a save under way). */
  readOnly: boolean;
  /** Why "Edit query" is off; null when it can be used. */
  editBlocked?: string | null;
  onEditQuery: () => void;
  /** A test passed: which table each column comes from. */
  onTested: (origin: QueryOrigin) => void;
  /** A problem of the check at `/source`. */
  problem?: string | null;
}

export function QuerySourceBlock({ modelId, sql, reads, source, readOnly, editBlocked = null, onEditQuery, onTested, problem }: QuerySourceBlockProps) {
  const several = readsSeveral(source);
  const [result, setResult] = useState<QueryTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const handed = useRef(onTested);
  handed.current = onTested;

  // Another query: what the last test showed is no longer about it
  useEffect(() => {
    seq.current += 1;
    setResult(null);
    setError(null);
    setTesting(false);
  }, [sql]);
  useEffect(
    () => () => {
      seq.current += 1;
    },
    [],
  );

  const answerRef = useRef<HTMLDivElement | null>(null);
  const showAnswer = () => {
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    answerRef.current?.scrollIntoView?.({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  };
  // Only the latest test sets one of these, so an answer that came too late scrolls nothing
  const answered = result !== null || error !== null;
  useEffect(() => {
    if (answered) showAnswer();
  }, [answered]);
  const outcome = error !== null ? TEST_OUTCOME.error : result ? TEST_OUTCOME[result.status] : null;

  const test = async () => {
    const mine = ++seq.current;
    setTesting(true);
    setError(null);
    // The rows of the test before are not shown under an answer that is not theirs
    setResult(null);
    try {
      const answer = await testDatasetQuery(modelId, sql, querySourceBody(source));
      if (mine !== seq.current) return;
      setResult(answer);
      if (answer.status === 'passed') handed.current(originOf(answer.columns, answer.reads, readsSeveral(source)));
    } catch (err) {
      if (mine === seq.current) setError(queryTestErrorMessage(err, isNewToModel(source)));
    } finally {
      if (mine === seq.current) setTesting(false);
    }
  };

  return (
    <Box component="section" aria-label="Source" sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
          <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
            Source{' '}
            <Box component="span" aria-hidden sx={{ color: 'error.main' }}>
              *
            </Box>
          </Typography>
          <QueryChip />
          <ReadOnlyChip />
          <Box sx={{ flex: '1 1 0' }} />
          {!readOnly && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: { xs: 44, sm: 36 }, textTransform: 'none' } }}>
              <Button variant="outlined" startIcon={testing ? <CircularProgress size={16} color="inherit" /> : <TestIcon aria-hidden />} onClick={() => void test()} disabled={testing || source === null}>
                Test query
              </Button>
              <Button variant="outlined" startIcon={<EditIcon aria-hidden />} onClick={onEditQuery} disabled={source === null || editBlocked !== null} title={editBlocked ?? undefined}>
                Edit query
              </Button>
            </Box>
          )}
        </Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, mt: outcome ? 1 : 0 }}>
          {/* Always in the page, so that a screen reader hears what is put in it */}
          <Box role="status" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, minWidth: 0 }}>
            {outcome && <StatusChip status={outcome.status} label={outcome.label} />}
            {result?.status === 'passed' && (
              <Typography component="span" variant="body2" color="text.secondary">
                {testCounts(result)}
              </Typography>
            )}
          </Box>
          {outcome && (
            <Button
              size="small"
              onClick={() => {
                showAnswer();
                // The next Tab goes on from the result, not from this button
                answerRef.current?.focus({ preventScroll: true });
              }}
              sx={{ minHeight: 44, textTransform: 'none' }}
            >
              View results
            </Button>
          )}
        </Box>
      </Box>
      <SqlCodeEditor value={sql} readOnly maxHeight="240px" aria-label="Query of the dataset" />
      {problem && (
        <Typography variant="caption" color="error">
          {problem}
        </Typography>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
        <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
          <ReadsChips tables={reads} />
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {source
            ? several
              ? `${sourcesOfQuery(source).map(sourceLabel).join(' + ')} · joined in Knecta`
              : `${sourceLabel(source)}${isNewToModel(source) ? ' · joins the model when you save the dataset' : ''}`
            : 'The connection of this model was deleted, so the query cannot be run.'}
        </Typography>
      </Box>
      {several && (
        <Typography variant="caption" color="text.secondary" role="note">
          DuckDB SQL over {sourcesOfQuery(source).length} connections. Knecta reads each table on its own connection, read-only, and joins the rows itself. The dataset works only inside Knecta: the export keeps the query, but other tools cannot run it.
        </Typography>
      )}
      {answered && (
        <Box ref={answerRef} tabIndex={-1} sx={{ minWidth: 0, scrollMargin: '16px' }}>
          {error && (
            <Alert severity="error" role="alert">
              {error}
            </Alert>
          )}
          {result && <QueryTestPanel result={result} sql={sql} connectionName={several ? null : (source?.connectionName ?? null)} sourceNames={sourceNamesByKey(source)} />}
        </Box>
      )}
    </Box>
  );
}
