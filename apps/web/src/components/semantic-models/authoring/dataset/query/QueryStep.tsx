/**
 * Step 1 of "Add dataset from a query" (#672, mocks 02, 03, 04 and 07): write
 * the query or ask AI for it, test it read-only, then go on to the dataset.
 * The same screen changes the query of a dataset that is open in the editor.
 *
 * "Continue" is on only after a test that passed on the text now in the
 * editor: any edit turns it off again. The API refuses everything that is
 * not one SELECT; this screen shows what it answered.
 *
 * Privacy: the rows of a test are in `result`, a state of this component.
 * They are never put in a store, a cache, the browser's storage or a log,
 * they are not part of what `onContinue` hands on, and they are gone when the
 * dialog closes. The conversation with the AI is kept the same way.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, Dialog, IconButton, Link, MenuItem, Step, StepLabel, Stepper, TextField, Tooltip, Typography } from '@mui/material';
import {
  Add as AddIcon,
  ArrowForward as ContinueIcon,
  Close as CloseIcon,
  FormatAlignLeft as FormatIcon,
  LockOutlined as LockIcon,
  PlayArrow as TestIcon,
  StorageOutlined as SourceIcon,
  TableChartOutlined as TableIcon,
} from '@mui/icons-material';
import {
  MAX_QUERY_HISTORY,
  MAX_QUERY_TURN,
  draftDatasetQuery,
  isQueryDatasetsOff,
  isQueryDraftOff,
  queryDraftErrorMessage,
  queryTestErrorMessage,
  testDatasetQuery,
  type QueryColumn,
  type QueryRead,
  type QueryTestResult,
} from '../../../../../services/semanticModelDatasetQueries';
import { SqlCodeEditor, StatusChip, useBreakpoint, useConfirm, type SqlCodeEditorHandle, type SqlLineMark } from '../../../../../ui';
import { formatSql } from '../../../../../ui/sql/sqlFormat';
import { AiButton } from '../../EditorParts';
import { useAiAvailable } from '../../useAiDraft';
import { engineLabel, sourceKeysOf, sourceLabel, type ModelSource } from '../modelSource';
import { TablePicker } from '../TablePicker';
import { AskAiPanel, type AiTurn } from './AskAiPanel';
import { ReadOnlyChip, ReadsChips } from './QueryParts';
import { QueryTestPanel, type PanelTab } from './QueryTestPanel';
import { readName, tablesNamedIn } from './queryDataset';
import { problemSentence } from './queryProblems';

/** A query that passed its test: what the dataset step is made from. Never a row. */
export interface TestedQuery {
  sql: string;
  columns: QueryColumn[];
  reads: QueryRead[];
}

/** What the step hands on, and takes back when the person returns to it. Never a row. */
export interface QueryStepState {
  sql: string;
  turns: AiTurn[];
  tested: TestedQuery | null;
}

export interface QueryStepProps {
  modelId: string;
  source: ModelSource;
  /**
   * The connections of a model with several: the person chooses the one the
   * query reads. Empty or left out, the query reads `source` and nothing is
   * asked. A query over several connections comes with #676.
   */
  sources?: ModelSource[];
  /** Another connection was chosen; `source` then follows. */
  onSource?: (source: ModelSource) => void;
  /** `edit`: the query of a dataset that is open in the editor. */
  mode?: 'new' | 'edit';
  /** The name of that dataset. */
  datasetName?: string;
  /** Where the step starts: the query of the dataset, or what the person left when going on. */
  initial?: Partial<QueryStepState>;
  /** The AI draft is switched on (`semanticModel.queryDatasets.ai.enabled`), as far as this user can know. */
  aiEnabled: boolean;
  onContinue: (state: QueryStepState & { tested: TestedQuery }) => void;
  onClose: () => void;
}

type Drafted = { sql: string; changed: number[]; reads: string[] };

const CHIP = {
  passed: { status: 'completed', label: 'Test passed' },
  blocked: { status: 'failed', label: 'Blocked' },
  failed: { status: 'failed', label: 'Test failed' },
  inconclusive: { status: 'needs_attention', label: 'Could not be tested' },
  none: { status: 'inconclusive', label: 'Not checked' },
} as const;

let nextTurn = 0;

export function QueryStep({ modelId, source, sources = [], onSource, mode = 'new', datasetName, initial, aiEnabled, onContinue, onClose }: QueryStepProps) {
  const { isPhone, isDesktop } = useBreakpoint();
  const confirm = useConfirm();
  const titleId = useId();
  const hintId = useId();
  const editorRef = useRef<SqlCodeEditorHandle | null>(null);

  // What closing would lose. The query of a stored dataset is stored, so only a change of it is work; a new
  // dataset has nothing stored, so a query the person comes back to from the dataset step is work too.
  const [start] = useState(() => (mode === 'edit' ? (initial?.sql ?? '') : ''));
  const [sql, setSql] = useState(() => initial?.sql ?? '');
  const sqlRef = useRef(sql);
  sqlRef.current = sql;

  // ---------------------------------------------------------------- test
  /** The answer of the last test, rows included. Only here. */
  const [result, setResult] = useState<QueryTestResult | null>(null);
  const [testedSql, setTestedSql] = useState<string | null>(null);
  /** A test that passed before the person went on, on a text they came back to. Its rows were dropped. */
  const [carried, setCarried] = useState<TestedQuery | null>(initial?.tested ?? null);
  const [testing, setTesting] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const [off, setOff] = useState(false);
  const [panelTab, setPanelTab] = useState<{ tab: PanelTab; n: number }>({ tab: 'result', n: 0 });
  const testSeq = useRef(0);

  const fresh = result !== null && testedSql === sql;
  const status = fresh ? result.status : carried && carried.sql === sql ? 'passed' : 'none';
  const tested: TestedQuery | null =
    fresh && result.status === 'passed' ? { sql, columns: result.columns, reads: result.reads } : !fresh && carried && carried.sql === sql ? carried : null;
  const blocked = fresh && result.status === 'blocked';
  const empty = sql.trim() === '';

  const test = async () => {
    if (empty || testing) return;
    const mine = ++testSeq.current;
    const asked = sql;
    setTesting(true);
    setTestError(null);
    setDrafted(null);
    try {
      const answer = await testDatasetQuery(modelId, asked, sourceKeysOf(source).sourceKeys);
      if (mine !== testSeq.current) return;
      setResult(answer);
      setTestedSql(asked);
      setCarried(null);
      setPanelTab((c) => ({ tab: answer.status === 'passed' ? 'result' : 'checks', n: c.n + 1 }));
    } catch (err) {
      if (mine !== testSeq.current) return;
      setResult(null);
      setTestedSql(null);
      // The last test of this text decides: one that got no answer takes back an earlier pass
      setCarried((c) => (c && c.sql === asked ? null : c));
      setTestError(queryTestErrorMessage(err));
      if (isQueryDatasetsOff(err)) setOff(true);
    } finally {
      if (mine === testSeq.current) setTesting(false);
    }
  };

  // ---------------------------------------------------------------- AI
  const providers = useAiAvailable(true);
  const [aiOff, setAiOff] = useState<string | null>(null);
  const aiOffered = aiEnabled && providers && aiOff === null;
  const [panel, setPanel] = useState(false);
  const [turns, setTurns] = useState<AiTurn[]>(() => initial?.turns ?? []);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  /** The draft the AI put in the editor, while the person has neither edited nor tested it. */
  const [drafted, setDrafted] = useState<Drafted | null>(null);
  const aiSeq = useRef(0);
  const byAi = drafted !== null && drafted.sql === sql;

  useEffect(
    () => () => {
      // Nothing answers into a closed dialog
      testSeq.current += 1;
      aiSeq.current += 1;
    },
    [],
  );

  const ask = async (request: string) => {
    const mine = ++aiSeq.current;
    const asked = sqlRef.current;
    const history = turns.slice(-MAX_QUERY_HISTORY).map((t) => ({ role: t.role, text: t.text.slice(0, MAX_QUERY_TURN) }));
    setTurns((cur) => [...cur, { id: ++nextTurn, role: 'user', text: request }]);
    setAiLoading(true);
    setAiError(null);
    try {
      const answer = await draftDatasetQuery(modelId, { request, ...(asked.trim() ? { currentSql: asked } : {}), ...(history.length > 0 ? { history } : {}), ...sourceKeysOf(source) });
      if (mine !== aiSeq.current) return;
      const turn: AiTurn = {
        id: ++nextTurn,
        role: 'assistant',
        text: answer.explanation.trim() || (answer.sql ? 'The query is in the editor.' : 'No query came out of this. Say it another way.'),
        reads: answer.reads.map(readName),
        problems: answer.sql === null ? answer.problems.map((p) => problemSentence(p, '')) : [],
      };
      if (answer.sql !== null && sqlRef.current !== asked) {
        // Typed over while the AI was answering: what a person wrote stays
        turn.problems = ['The query changed while the AI was answering, so its draft was left out. Ask again to use it.'];
      } else if (answer.sql !== null) {
        const draft = answer.sql;
        turn.inEditor = true;
        turn.before = asked;
        setSql(draft);
        setDrafted({ sql: draft, changed: answer.changed.map((c) => c.line), reads: turn.reads ?? [] });
      }
      setTurns((cur) => [...cur.map((t) => (turn.inEditor && t.inEditor ? { ...t, inEditor: false } : t)), turn]);
    } catch (err) {
      if (mine !== aiSeq.current) return;
      if (isQueryDraftOff(err)) {
        setAiOff(queryDraftErrorMessage(err));
        setPanel(false);
      } else {
        setAiError(queryDraftErrorMessage(err));
        if (isQueryDatasetsOff(err)) setOff(true);
      }
    } finally {
      if (mine === aiSeq.current) setAiLoading(false);
    }
  };

  const undo = (turn: AiTurn) => {
    setSql(turn.before ?? '');
    setDrafted(null);
    setTurns((cur) => cur.map((t) => (t.id === turn.id ? { ...t, inEditor: false } : t)));
  };

  // ---------------------------------------------------------------- the draft
  const dirty = sql !== start || turns.length > (mode === 'edit' ? (initial?.turns?.length ?? 0) : 0);
  useEffect(() => {
    if (!dirty) return undefined;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  const requestClose = async () => {
    if (dirty) {
      const ok = await confirm({
        title: 'Discard your changes?',
        body: mode === 'edit' ? 'What you changed in the query is lost when you close. The dataset keeps the query it has.' : 'The query you wrote is lost when you close. Nothing was stored.',
        confirmLabel: 'Discard',
        destructive: true,
      });
      if (!ok) return;
    }
    onClose();
  };

  const [picking, setPicking] = useState(false);

  /** The connection the query reads changed: a test, or a draft of the AI, was about the other one. */
  const choosable = sources.length > 1 && onSource !== undefined;
  const changeSource = (key: string) => {
    const next = sources.find((s) => s.key === key);
    if (!next || next.key === source.key) return;
    testSeq.current += 1;
    aiSeq.current += 1;
    setTesting(false);
    setAiLoading(false);
    setResult(null);
    setTestedSql(null);
    setCarried(null);
    setTestError(null);
    setDrafted(null);
    onSource?.(next);
  };
  const insert = (text: string) => {
    if (editorRef.current?.insert(text)) return;
    setSql((cur) => (cur === '' || /\s$/.test(cur) ? `${cur}${text}` : `${cur} ${text}`));
  };

  const marks: SqlLineMark[] = fresh
    ? result.problems.filter((p) => p.line !== undefined).map((p) => ({ line: p.line as number, ...(p.column !== undefined ? { column: p.column } : {}), severity: 'error' as const, message: problemSentence(p, sql) }))
    : [];
  const reads = fresh && result.reads.length > 0 ? result.reads.map(readName) : byAi && drafted.reads.length > 0 ? drafted.reads : tested ? tested.reads.map(readName) : tablesNamedIn(sql);
  const engine = engineLabel(source.dbType);

  const hint = testing
    ? 'Running the query read-only...'
    : empty
      ? aiOffered
        ? 'Write one SELECT, or ask AI for it.'
        : 'Write one SELECT.'
      : blocked
        ? 'Change the query so that it only reads, then test it.'
        : status === 'passed'
          ? fresh
            ? 'The query runs and only reads. Each column becomes a field in the next step.'
            : 'Tested, and not changed since. Test again to see the rows.'
          : fresh && result.status === 'failed'
            ? 'Fix the problem, then test again.'
            : fresh && result.status === 'inconclusive'
              ? 'Could not be tested. Test again.'
              : 'Not tested yet. Test runs the query read-only and shows the first rows.';

  const testButton = (
    <Button
      variant={tested ? 'outlined' : 'contained'}
      startIcon={testing ? <CircularProgress size={16} color="inherit" /> : <TestIcon aria-hidden />}
      onClick={() => void test()}
      disabled={empty || testing || blocked || off}
      fullWidth={isPhone}
    >
      Test query
    </Button>
  );
  const continueButton = (
    <Button
      variant="contained"
      endIcon={<ContinueIcon aria-hidden />}
      onClick={() => tested && onContinue({ sql, turns, tested })}
      disabled={tested === null || testing}
      aria-describedby={hintId}
      fullWidth={isPhone}
    >
      {mode === 'edit' ? 'Use this query' : 'Continue to the dataset'}
    </Button>
  );
  const aiButton = aiOffered ? <AiButton label="Ask AI" active={panel} onClick={() => setPanel((c) => !c)} loading={aiLoading && !panel} /> : null;
  const chip = CHIP[status as keyof typeof CHIP];

  return (
    <>
      <Dialog
        open
        onClose={() => void requestClose()}
        fullWidth
        maxWidth={panel && isDesktop ? 'lg' : 'md'}
        fullScreen={isPhone}
        aria-labelledby={titleId}
        PaperProps={{ sx: { display: 'flex', flexDirection: 'column', height: { sm: 'min(92vh, 900px)' } } }}
      >
        <Box component="header" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: { xs: 2, sm: 3 }, pt: { xs: 1, sm: 2 }, pb: 1.5, borderBottom: 1, borderColor: 'divider' }}>
          <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
            <Typography id={titleId} component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>
              {mode === 'edit' ? `Edit the query of ${datasetName || 'the dataset'}` : 'New dataset from a query'}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {mode === 'edit'
                ? 'Change the query and test it. The dataset is not changed until you save it.'
                : 'Step 1 of 2 · write or ask for the query, test it, then describe the dataset'}
            </Typography>
            {isPhone && (
              <Box sx={{ mt: 1 }}>
                <StatusChip status={chip.status} label={chip.label} />
              </Box>
            )}
          </Box>
          {!isPhone && <StatusChip status={chip.status} label={chip.label} />}
          {isPhone && aiButton}
          <IconButton aria-label="Close" onClick={() => void requestClose()} sx={{ width: 44, height: 44, flexShrink: 0 }}>
            <CloseIcon />
          </IconButton>
        </Box>

        <Box sx={{ flex: '1 1 0', minHeight: 0, display: 'flex' }}>
          <Box sx={{ flex: '1 1 0', minWidth: 0, overflowY: 'auto', px: { xs: 2, sm: 3 }, py: 2, display: 'flex', flexDirection: 'column', gap: 2, '& > *': { flexShrink: 0 } }}>
            {mode === 'new' && (
              <Stepper activeStep={0} aria-label="Steps" sx={{ maxWidth: 360 }}>
                <Step>
                  <StepLabel>Query</StepLabel>
                </Step>
                <Step>
                  <StepLabel>Dataset</StepLabel>
                </Step>
              </Stepper>
            )}

            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Typography variant="body2" color="text.secondary">
                Reads from
              </Typography>
              {choosable ? (
                <TextField
                  select
                  size="small"
                  value={source.key ?? ''}
                  onChange={(e) => changeSource(e.target.value)}
                  disabled={testing || aiLoading}
                  inputProps={{ 'aria-label': 'Connection the query reads' }}
                  sx={{ minWidth: { xs: '100%', sm: 260 }, maxWidth: '100%', '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 40 } } }}
                >
                  {sources.map((s) => (
                    <MenuItem key={s.key} value={s.key} sx={{ minHeight: 44 }}>
                      {[sourceLabel(s), s.databaseName].filter(Boolean).join(' · ')}
                    </MenuItem>
                  ))}
                </TextField>
              ) : (
                <Chip variant="outlined" icon={<SourceIcon aria-hidden />} label={sourceLabel(source)} sx={{ maxWidth: '100%' }} />
              )}
              <Tooltip title="A query reads one connection for now. Joining tables of several connections comes later.">
                <span>
                  <Button variant="outlined" size="small" startIcon={<AddIcon aria-hidden />} disabled sx={{ minHeight: { xs: 44, sm: 32 }, textTransform: 'none' }}>
                    Connection
                  </Button>
                </span>
              </Tooltip>
            </Box>

            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
                Query{' '}
                <Box component="span" aria-hidden sx={{ color: 'error.main' }}>
                  *
                </Box>
              </Typography>
              <ReadOnlyChip />
              <Box sx={{ flex: '1 1 0' }} />
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: { xs: 44, sm: 36 }, textTransform: 'none' } }}>
                <Button variant="outlined" startIcon={<TableIcon aria-hidden />} onClick={() => setPicking(true)}>
                  Insert a table
                </Button>
                <Button variant="outlined" startIcon={<FormatIcon aria-hidden />} onClick={() => setSql((cur) => formatSql(cur))} disabled={empty}>
                  Format
                </Button>
                {!isPhone && aiButton}
              </Box>
            </Box>

            {aiOff && (
              <Alert severity="info" onClose={() => setAiOff(null)}>
                {aiOff} You can still write the query yourself.
              </Alert>
            )}
            {byAi && (
              <Alert severity="info" role="status" icon={false} sx={{ border: 1, borderColor: 'secondary.main', bgcolor: 'transparent' }}>
                <strong>Drafted by AI.</strong> Read it, then test it. Nothing is stored until you save the dataset.
              </Alert>
            )}

            <SqlCodeEditor
              ref={editorRef}
              value={sql}
              onChange={setSql}
              minHeight="200px"
              maxHeight="360px"
              marks={marks}
              changedLines={byAi ? drafted.changed : []}
              placeholder="SELECT ... FROM schema.table"
              aria-label="Query"
            />

            <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
              <Box sx={{ flex: '1 1 240px', minWidth: 0 }}>
                <ReadsChips tables={reads} />
              </Box>
              <Typography variant="caption" color="text.secondary">
                {engine ? `${engine} SQL · one SELECT` : 'One SELECT'}
              </Typography>
            </Box>

            {testError && (
              <Alert severity="error" role="alert">
                {testError}
              </Alert>
            )}

            {result ? (
              <QueryTestPanel key={panelTab.n} result={result} sql={testedSql ?? sql} connectionName={source.connectionName} stale={!fresh} initialTab={panelTab.tab} />
            ) : (
              <Alert severity="info" icon={<LockIcon fontSize="inherit" aria-hidden />}>
                <strong>Only reading is possible.</strong> Knecta refuses anything that is not one SELECT before it reaches the database, and runs it in a read-only session. No insert, update or delete.
              </Alert>
            )}
          </Box>
          {panel && aiOffered && (
            <AskAiPanel turns={turns} loading={aiLoading} error={aiError} hasQuery={!empty} onAsk={(r) => void ask(r)} onUndo={undo} onClose={() => setPanel(false)} sheet={!isDesktop} />
          )}
        </Box>

        <Box
          component="footer"
          sx={{
            display: 'flex',
            flexDirection: { xs: 'column', sm: 'row' },
            alignItems: { xs: 'stretch', sm: 'center' },
            gap: 1,
            px: { xs: 2, sm: 3 },
            py: 1.5,
            borderTop: 1,
            borderColor: 'divider',
            '& .MuiButton-root': { minHeight: 44, textTransform: 'none', flexShrink: 0 },
          }}
        >
          <Typography id={hintId} variant="body2" color="text.secondary" role="status" sx={{ flex: '1 1 0', minWidth: 0 }}>
            {hint}{' '}
            {isPhone && fresh && result.status === 'passed' && (
              <Link component="button" type="button" onClick={() => setPanelTab((c) => ({ tab: 'checks', n: c.n + 1 }))} sx={{ typography: 'body2', minHeight: 44 }}>
                See the checks
              </Link>
            )}
          </Typography>
          {isPhone ? (
            <>
              {continueButton}
              {testButton}
            </>
          ) : (
            <>
              <Button onClick={() => void requestClose()}>Cancel</Button>
              {testButton}
              {continueButton}
            </>
          )}
        </Box>
      </Dialog>
      {picking && (
        <TablePicker
          modelId={modelId}
          source={source}
          pick={(table) => {
            setPicking(false);
            insert([source.databaseName, table.schema, table.table].filter(Boolean).join('.'));
          }}
          onBack={() => setPicking(false)}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}
