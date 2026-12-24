/**
 * What a test of a dataset query answered (#672, mocks 03 and 04).
 *
 * Passed: the tabs Result, Checks and Columns. Blocked: the query was not
 * sent, with each problem on its line and the three read-only layers in the
 * state they really have. Failed or inconclusive: the problems and the checks.
 *
 * The rows are props of this component and nothing else: it keeps none,
 * writes none anywhere, and they are gone when the dialog that holds the
 * result closes.
 */
import { useId, useState } from 'react';
import { Alert, AlertTitle, Box, Tab, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Tabs, Typography } from '@mui/material';
import { InfoOutlined as InfoIcon, MergeType as JoinIcon, StorageOutlined as SourceIcon } from '@mui/icons-material';
import type { QueryColumn, QueryProblem, QueryTestResult } from '../../../../../services/semanticModelDatasetQueries';
import { StatusChip, useBreakpoint } from '../../../../../ui';
import { ReadOnlyChip } from './QueryParts';
import { shortTable } from './queryDataset';
import { CHECK_LABEL, OUTCOME_LABEL, OUTCOME_STATUS, checkSentence, inconclusiveSentence, problemPlace, problemSentence, readOnlyLayers } from './queryProblems';

export interface QueryTestPanelProps {
  result: QueryTestResult;
  /** The text that was tested: a problem's word is read from it. */
  sql: string;
  connectionName: string | null;
  /** The text in the editor is no longer the one tested. */
  stale?: boolean;
  /** Open on this tab ("See the checks"). */
  initialTab?: PanelTab;
  /** #676: the connection name of each source key, for the rows read per connection. */
  sourceNames?: Record<string, string>;
}

export type PanelTab = 'result' | 'checks' | 'columns';

const n = (v: number) => v.toLocaleString('en-US');
const seconds = (ms: number) => `${(ms / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

/** Widest a value of the result table is drawn; a longer one ends in an ellipsis. */
const CELL_MAX_WIDTH = 320;
/** From this length a value may not fit its cell, so it carries its whole text as a title. */
const LONG_VALUE = 28;

function cellText(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function QueryTestPanel({ result, sql, connectionName, stale = false, initialTab, sourceNames = {} }: QueryTestPanelProps) {
  const passed = result.status === 'passed';
  const [tab, setTab] = useState<PanelTab>(initialTab ?? (passed ? 'result' : 'checks'));
  const id = useId();
  const done = result.checks.filter((c) => c.outcome === 'passed').length;
  const shown: PanelTab = !passed && tab === 'result' ? 'checks' : tab;

  if (result.status === 'blocked') return <Blocked result={result} sql={sql} connectionName={connectionName} />;

  return (
    <Box component="section" aria-label="Test result" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      {stale && (
        <Alert severity="info" role="status">
          The query changed after this test. Test it again to continue.
        </Alert>
      )}
      {result.status === 'failed' && (
        <Alert severity="error" role="alert">
          <AlertTitle>The query did not pass the test</AlertTitle>
          <ProblemList problems={result.problems} sql={sql} inputRowCap={result.inputRowCap} />
        </Alert>
      )}
      {result.status === 'inconclusive' && (
        <Alert severity="warning" role="alert">
          {inconclusiveSentence(result)}
        </Alert>
      )}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 2, rowGap: 0.5, borderBottom: 1, borderColor: 'divider' }}>
        <Tabs value={shown} onChange={(_, v: PanelTab) => setTab(v)} variant="scrollable" allowScrollButtonsMobile aria-label="Test result" sx={{ flex: '1 1 auto', minWidth: 0, '& .MuiTab-root': { minHeight: 44, textTransform: 'none' } }}>
          {passed && <Tab value="result" id={`${id}-result`} aria-controls={`${id}-panel`} label={`Result · ${result.truncated ? `first ${n(result.rows.length)} rows` : `${n(result.rows.length)} ${result.rows.length === 1 ? 'row' : 'rows'}`}`} />}
          <Tab value="checks" id={`${id}-checks`} aria-controls={`${id}-panel`} label={`Checks · ${done} of ${result.checks.length}`} />
          {result.columns.length > 0 && <Tab value="columns" id={`${id}-columns`} aria-controls={`${id}-panel`} label={`Columns · ${n(result.columns.length)}`} />}
        </Tabs>
        {passed && (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5, pb: 0.5 }}>
            <Typography variant="body2" color="text.secondary">
              {result.rowCount === null ? (
                result.rowCountReason === 'timeout' ? 'Rows not counted in time' : 'Rows not counted'
              ) : (
                <>
                  <Box component="strong" sx={{ color: 'text.primary' }}>
                    {n(result.rowCount)}
                  </Box>{' '}
                  {result.rowCount === 1 ? 'row' : 'rows'}
                </>
              )}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              <Box component="strong" sx={{ color: 'text.primary' }}>
                {n(result.columns.length)}
              </Box>{' '}
              {result.columns.length === 1 ? 'column' : 'columns'}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              <Box component="strong" sx={{ color: 'text.primary' }}>
                {seconds(result.durationMs)}
              </Box>
            </Typography>
            <ReadOnlyChip />
          </Box>
        )}
      </Box>
      <Box role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${shown}`} sx={{ minWidth: 0 }}>
        {shown === 'result' && (
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
            <Inputs result={result} sourceNames={sourceNames} />
            <Rows result={result} />
          </Box>
        )}
        {shown === 'checks' && <Checks result={result} connectionName={connectionName} />}
        {shown === 'columns' && <Columns columns={result.columns} />}
      </Box>
    </Box>
  );
}

function ProblemList({ problems, sql, inputRowCap }: { problems: QueryProblem[]; sql: string; inputRowCap?: number }) {
  if (problems.length === 0) return null;
  return (
    <Box component="ul" aria-label="Problems of the query" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5 }}>
      {problems.map((p, i) => (
        <Box component="li" key={i} sx={{ display: 'flex', gap: 1.5, overflowWrap: 'anywhere' }}>
          {problemPlace(p) && (
            <Typography component="span" variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600, whiteSpace: 'nowrap' }}>
              {problemPlace(p)}
            </Typography>
          )}
          <Typography component="span" variant="body2">
            {problemSentence(p, sql, inputRowCap)}
          </Typography>
        </Box>
      ))}
    </Box>
  );
}

/** Mock 04: the query was not sent, why, and how read-only is enforced. */
function Blocked({ result, sql, connectionName }: { result: QueryTestResult; sql: string; connectionName: string | null }) {
  const refusedBySession = result.problems.some((p) => p.code === 'write_refused');
  return (
    <Box component="section" aria-label="Test result" sx={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
      <Alert severity="error" role="alert">
        <AlertTitle>{refusedBySession ? 'The database refused this query' : 'This query was not sent to the database'}</AlertTitle>
        <ProblemList problems={result.problems} sql={sql} inputRowCap={result.inputRowCap} />
        <Typography variant="body2" sx={{ mt: 1 }}>
          Test and Continue are off until the query only reads.
        </Typography>
      </Alert>
      <Layers result={result} connectionName={connectionName} />
    </Box>
  );
}

function Layers({ result, connectionName }: { result: QueryTestResult; connectionName: string | null }) {
  const id = useId();
  return (
    <Box component="section" aria-labelledby={id} sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      <Box>
        <Typography id={id} component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
          How read-only is enforced
        </Typography>
        <Typography variant="body2" color="text.secondary">
          Three layers; each one refuses by itself
        </Typography>
      </Box>
      <Box component="ol" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }}>
        {readOnlyLayers(result, connectionName).map((layer) => (
          <Box component="li" key={layer.title} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
            <Box sx={{ flex: '1 1 260px', minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {layer.title}
              </Typography>
              <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                {layer.text}
              </Typography>
            </Box>
            <StatusChip status={layer.status} label={layer.state} />
          </Box>
        ))}
      </Box>
    </Box>
  );
}

function Checks({ result, connectionName }: { result: QueryTestResult; connectionName: string | null }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      <Box component="ul" aria-label="Checks of the query" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }}>
        {result.checks.map((c) => (
          <Box component="li" key={c.name} sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', gap: 1.5 }}>
            <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {CHECK_LABEL[c.name]}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {checkSentence(c, result)}
              </Typography>
            </Box>
            <StatusChip status={OUTCOME_STATUS[c.outcome]} label={OUTCOME_LABEL[c.outcome]} />
          </Box>
        ))}
      </Box>
      <Layers result={result} connectionName={connectionName} />
    </Box>
  );
}

/**
 * #676, mock 05: what Knecta read of each table on its own connection, and
 * how long the join took. Counts and timings only. Nothing for a query over
 * one connection.
 */
function Inputs({ result, sourceNames }: { result: QueryTestResult; sourceNames: Record<string, string> }) {
  if (!result.inputs || result.inputs.length === 0) return null;
  return (
    <Box component="ul" aria-label="Rows read per connection" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexWrap: 'wrap', columnGap: 3, rowGap: 0.5, minWidth: 0 }}>
      {result.inputs.map((input, i) => (
        <Typography component="li" variant="body2" color="text.secondary" key={`${input.sourceKey}:${input.table}:${i}`} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, minWidth: 0, overflowWrap: 'anywhere' }}>
          <SourceIcon fontSize="small" aria-hidden />
          <span>
            {sourceNames[input.sourceKey] ?? input.sourceKey} · <Box component="span" sx={{ fontFamily: 'monospace' }}>{input.table}</Box>:{' '}
            <Box component="strong" sx={{ color: 'text.primary' }}>
              {n(input.rows)}
            </Box>{' '}
            {input.rows === 1 ? 'row' : 'rows'} read in {seconds(input.durationMs)}
          </span>
        </Typography>
      ))}
      {result.joinMs !== undefined && (
        <Typography component="li" variant="body2" color="text.secondary" sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75 }}>
          <JoinIcon fontSize="small" aria-hidden />
          <span>Joined in Knecta in {seconds(result.joinMs)}</span>
        </Typography>
      )}
    </Box>
  );
}

function Columns({ columns }: { columns: QueryColumn[] }) {
  return (
    <TableContainer sx={{ border: 1, borderColor: 'divider', borderRadius: 1, maxHeight: 320 }}>
      <Table size="small" stickyHeader aria-label="Columns of the result">
        <TableHead>
          <TableRow>
            <TableCell>Column</TableCell>
            <TableCell>Data type</TableCell>
            <TableCell>From</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {columns.map((c, i) => (
            <TableRow key={`${c.name}-${i}`}>
              <TableCell sx={{ fontFamily: 'monospace', fontWeight: 600, overflowWrap: 'anywhere' }}>{c.name}</TableCell>
              <TableCell sx={{ fontFamily: 'monospace' }}>{c.dataType === 'unknown' ? 'Not known' : c.dataType}</TableCell>
              <TableCell sx={{ fontFamily: c.fromTable ? 'monospace' : undefined, color: c.fromTable ? undefined : 'text.secondary' }}>
                {c.fromTable ? shortTable(c.fromTable) : 'Computed, or not known'}
                {c.hidden ? ' · values hidden' : ''}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function Rows({ result }: { result: QueryTestResult }) {
  const { isPhone } = useBreakpoint();
  const { columns, rows } = result;
  const more = result.truncated && result.rowCount !== null ? result.rowCount - rows.length : 0;
  const text = (row: unknown[], i: number) => (columns[i].hidden === true ? '[hidden]' : cellText(row[i]));
  /** One value. In the table (`oneLine`) it stays on its line and a long one ends in an ellipsis, with the whole text as its title. */
  const value = (row: unknown[], i: number, oneLine = false) => {
    const hidden = columns[i].hidden === true;
    const empty = row[i] === null || row[i] === undefined;
    const shown = text(row, i);
    return (
      <Box
        component="span"
        title={oneLine && shown.length > LONG_VALUE ? shown : undefined}
        sx={{
          color: hidden || empty ? 'text.secondary' : undefined,
          fontStyle: hidden || empty ? 'italic' : undefined,
          ...(oneLine ? { display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : { overflowWrap: 'anywhere' }),
        }}
      >
        {shown}
      </Box>
    );
  };
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }}>
      {rows.length === 0 ? (
        <Typography variant="body2" role="status" sx={{ border: 1, borderStyle: 'dashed', borderColor: 'divider', borderRadius: 1, p: 2 }}>
          The query runs and returns no row. Its columns still become the fields of the dataset.
        </Typography>
      ) : isPhone ? (
        <Box component="ul" aria-label="First rows of the result" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 360, overflowY: 'auto' }}>
          {rows.map((row, r) => (
            <Box component="li" key={r} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, p: 1.25, display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)', columnGap: 1, rowGap: 0.25 }}>
              {columns.map((c, i) => (
                <Box key={i} sx={{ display: 'contents' }}>
                  <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                    {c.name}
                  </Typography>
                  <Typography variant="body2">{value(row, i)}</Typography>
                </Box>
              ))}
            </Box>
          ))}
        </Box>
      ) : (
        <TableContainer tabIndex={0} sx={{ border: 1, borderColor: 'divider', borderRadius: 1, maxHeight: 280, maxWidth: '100%', overflowX: 'auto' }}>
          {/* As wide as its columns need: the container scrolls sideways, no cell breaks a word */}
          <Table size="small" stickyHeader aria-label="First rows of the result" sx={{ width: 'max-content', minWidth: '100%' }}>
            <TableHead>
              <TableRow>
                {columns.map((c, i) => (
                  <TableCell key={i} sx={{ whiteSpace: 'nowrap', verticalAlign: 'top' }}>
                    <Box component="span" sx={{ display: 'block', fontFamily: 'monospace', fontWeight: 600 }}>
                      {c.name}
                    </Box>
                    <Typography component="span" variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
                      {c.dataType === 'unknown' ? 'type not known' : c.dataType}
                    </Typography>
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((row, r) => (
                <TableRow key={r}>
                  {columns.map((_, i) => (
                    <TableCell key={i} sx={{ whiteSpace: 'nowrap', maxWidth: CELL_MAX_WIDTH }}>
                      {value(row, i, true)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {more > 0 && (
        <Typography variant="caption" color="text.secondary">
          {n(more)} more {more === 1 ? 'row is' : 'rows are'} not shown.
        </Typography>
      )}
      <Typography variant="body2" color="text.secondary" sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <InfoIcon fontSize="small" aria-hidden />
        The rows are shown to you only. Knecta does not store or log them, and AI never sees them.
      </Typography>
    </Box>
  );
}
