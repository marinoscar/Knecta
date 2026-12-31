/**
 * "Add dataset" (#623): choose how to start (mock 01), pick a table (mock 02),
 * then the dataset editor. `table` skips to the editor with that table
 * ("Add without AI" of the schema changes).
 *
 * "From a query" (#672) has a step of its own before the editor: the query,
 * tested read-only. "Edit query" in the editor comes back to it with the
 * query, the conversation and what was typed in the editor kept; the rows of
 * a test are never kept.
 *
 * The connection comes first (#647) when there is one to choose: the model
 * has several, or the person may read connections and add from another one.
 * A choice goes with every request about the new dataset. A query is asked
 * the same (#1324): it reads one connection, of the model or not yet, or, in
 * its own step, more of those the model has (#676). Going back to change the
 * connection keeps the text of the query and what was typed in the dataset,
 * and drops what was known about the query: its test and the conversation.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, IconButton, Radio, RadioGroup, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { Close as CloseIcon, DataObject as QueryIcon, Edit as HandIcon, TableChartOutlined as TableIcon } from '@mui/icons-material';
import { datasetFromTable, tablesErrorMessage, type Fragment } from '../../../../services/semanticModelAuthoring';
import { ErrorBanner, ListSkeleton, useBreakpoint, useConfirm } from '../../../../ui';
import type { SaveOutcome } from '../saveSequence';
import { DatasetEditor, type TableDraft } from './DatasetEditor';
import type { SemanticModelSource, SourceChoice } from '../../../../types';
import { severalSources, type TableScope } from '../../modelSources';
import { asSourceOfModel, isNewToModel, modelSourceOfEntry, querySources, readsSeveral, sameSource, sourcesOfQuery, type ModelSource } from './modelSource';
import { SourceStep } from './SourceStep';
import { TablePicker } from './TablePicker';
import { QueryStep, type ClearedState, type QueryStepState, type TestedQuery } from './query/QueryStep';
import { datasetFromQuery, originOf } from './query/queryDataset';
import { useQueryDatasetsFeature } from './query/useQueryDatasetsFeature';

type Start = 'table' | 'query' | 'hand';
type Step =
  | { at: 'choose' }
  | { at: 'source' }
  | { at: 'pick' }
  | { at: 'load'; table: string }
  | { at: 'edit'; draft: TableDraft | null }
  | { at: 'query' }
  /** `n` makes a new editor for each query that is continued with. */
  | { at: 'dataset'; tested: TestedQuery; fragment: Fragment; n: number };

export interface AddDatasetFlowProps {
  modelId: string;
  modelVersion: number;
  document: Record<string, unknown> | null;
  modelName: string;
  /** Null when the model's connection is gone: only "By hand" is left. */
  source: ModelSource | null;
  /** Every source of the model. */
  sources?: readonly SemanticModelSource[];
  /** `connections:read`: a table of a connection the model does not use yet can be added. */
  canReadConnections?: boolean;
  /** "public.returns": start with this table. */
  table?: string;
  /** Where that table is, as the API named it. */
  tableScope?: Omit<TableScope, 'table'>;
  onSaved: (outcome: SaveOutcome) => void;
  onClose: () => void;
  onReload: () => void;
  /** Why the table is added, said in the steps that find it (OSL.3). */
  notice?: ReactNode;
}

export function AddDatasetFlow({ modelId, modelVersion, document, modelName, source: only, sources = [], canReadConnections = false, table, tableScope, onSaved, onClose, onReload, notice }: AddDatasetFlowProps) {
  const listed = sources.length > 0;
  const several = severalSources(sources);
  /** Where the table is: the only connection of the model until another one is chosen. */
  const [source, setSource] = useState<ModelSource | null>(() => {
    if (table && tableScope) return modelSourceOfEntry(tableScope, sources) ?? (several ? null : only);
    return several ? null : only;
  });
  const hasConnection = several || only !== null;
  // A table of a connection this page does not know yet is not looked for in another one
  const [step, setStep] = useState<Step>(() => (!table ? { at: 'choose' } : several && !source ? { at: 'source' } : { at: 'load', table }));
  const [start, setStart] = useState<Start>(hasConnection ? 'table' : 'hand');
  const edit = useCallback((draft: TableDraft | null) => setStep({ at: 'edit', draft }), []);
  const feature = useQueryDatasetsFeature();
  const chosenStart: Start = start === 'query' && !feature.enabled ? 'hand' : start;
  const asksSource = several || (chosenStart !== 'hand' && canReadConnections && listed);
  /** #672: the connections of a model with several, which a query can combine (#676). */
  const [queryChoices] = useState(() => querySources(sources));
  /** What the query reads, once a person said so: sources of the model, or one connection it does not read yet (#1324). */
  const [querySource, setQuerySource] = useState<ModelSource | null>(null);
  const queryFrom: ModelSource | null = querySource ?? (several ? (queryChoices[0] ?? null) : only);
  /** The query step as the person left it, and what they had typed in the dataset step. No row of a test. */
  const [query, setQuery] = useState<{ state: QueryStepState | null; carry: Fragment | null; n: number; hadTest?: boolean; cleared?: ClearedState | null }>({ state: null, carry: null, n: 0 });

  /** The query is kept while the person is in a step before it: closing there loses it as closing its own step does. */
  const confirm = useConfirm();
  const atRisk = query.state !== null && (query.state.sql.trim() !== '' || query.state.turns.length > 0) && (step.at === 'choose' || step.at === 'source' || step.at === 'pick');
  useEffect(() => {
    if (!atRisk) return undefined;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [atRisk]);
  const requestClose = async () => {
    if (atRisk && !(await confirm({ title: 'Discard your changes?', body: 'The query you wrote is lost when you close. Nothing was stored.', confirmLabel: 'Discard', destructive: true }))) return;
    onClose();
  };

  /** The connection of the query was chosen. The same one again changes nothing, also not the others the query reads. */
  const readFrom = (chosen: ModelSource) => {
    const next = several ? asSourceOfModel(chosen, queryChoices) : only && isNewToModel(chosen) ? asSourceOfModel(chosen, [only]) : (only ?? chosen);
    if (!sameSource(next, queryFrom)) {
      setQuerySource(next);
      setQuery((c) => ({
        ...c,
        state: c.state && { sql: c.state.sql, turns: [], tested: null },
        hadTest: false,
        cleared: c.state && { test: c.hadTest === true || c.cleared?.test === true, conversation: c.state.turns.length > 0 || c.cleared?.conversation === true },
      }));
    }
    setStep({ at: 'query' });
  };

  if (step.at === 'dataset' && queryFrom)
    return (
      <DatasetEditor
        key={step.n}
        modelId={modelId}
        modelVersion={modelVersion}
        document={document}
        source={queryFrom}
        opened={null}
        initialFragment={step.fragment}
        query={{
          origin: originOf(step.tested.columns, step.tested.reads, readsSeveral(queryFrom)),
          onEditQuery: (fragment) => {
            // The query as the draft has it now: it may have been changed in the YAML tab since its test
            const sql = typeof fragment.source === 'string' ? fragment.source : null;
            setQuery((c) => ({ ...c, carry: fragment, state: c.state && sql !== null ? { ...c.state, sql } : c.state }));
            setStep({ at: 'query' });
          },
        }}
        canWrite
        onSaved={onSaved}
        onClose={onClose}
        onReload={onReload}
      />
    );
  if (step.at === 'query' && queryFrom)
    return (
      <QueryStep
        modelId={modelId}
        source={queryFrom}
        sources={isNewToModel(queryFrom) ? [] : queryChoices}
        onSource={setQuerySource}
        connectionInModel={isNewToModel(queryFrom) && sources.some((s) => s.connectionId === queryFrom.connectionId)}
        cleared={query.cleared}
        initial={query.state ?? undefined}
        aiEnabled={feature.ai}
        onContinue={(state) => {
          setQuery((c) => ({ state, carry: c.carry, n: c.n + 1 }));
          setStep({ at: 'dataset', tested: state.tested, fragment: datasetFromQuery(state.tested.sql, state.tested.columns, query.carry, sourcesOfQuery(queryFrom).flatMap((s) => s.key ?? [])), n: query.n + 1 });
        }}
        onBack={
          asksSource
            ? (state, hadTest) => {
                // The notice of an earlier change stands until a test on the new connection has answered
                setQuery((c) => ({ ...c, state, hadTest, cleared: hadTest ? null : c.cleared }));
                setStep({ at: 'source' });
              }
            : undefined
        }
        onClose={onClose}
      />
    );

  if (step.at === 'edit')
    return (
      <DatasetEditor
        modelId={modelId}
        modelVersion={modelVersion}
        document={document}
        source={source}
        opened={null}
        initialFragment={step.draft?.fragment}
        fromTable={step.draft ?? undefined}
        canWrite
        onSaved={onSaved}
        onClose={onClose}
        onReload={onReload}
      />
    );
  if (step.at === 'load') return <TableLoader modelId={modelId} table={step.table} onLoaded={edit} choice={source?.choice} onOther={source ? () => setStep({ at: 'pick' }) : undefined} onClose={onClose} />;
  if (step.at === 'pick' && source) return <TablePicker notice={notice} modelId={modelId} source={source} onUse={edit} onBack={() => setStep({ at: asksSource ? 'source' : 'choose' })} onClose={() => void requestClose()} />;
  if (step.at === 'source')
    return (
      <SourceStep
        notice={notice}
        sources={sources}
        canReadConnections={canReadConnections}
        chosen={chosenStart === 'query' ? queryFrom : source}
        forQuery={chosenStart === 'query'}
        onContinue={(chosen) => {
          if (chosenStart === 'query') return readFrom(chosen);
          setSource(chosen);
          if (start === 'table') setStep({ at: 'pick' });
          else edit(null);
        }}
        onBack={() => setStep({ at: 'choose' })}
        onClose={() => void requestClose()}
      />
    );
  return (
    <ChooseStart
      notice={notice}
      subtitle={several ? `${modelName} · ${sources.length} connections` : only ? `${modelName} · connection ${only.connectionName}` : modelName}
      hasConnection={hasConnection}
      withQuery={feature.enabled}
      start={chosenStart}
      onStart={setStart}
      onContinue={() => {
        if (asksSource) return setStep({ at: 'source' });
        if (chosenStart === 'query') return queryFrom ? setStep({ at: 'query' }) : edit(null);
        // Going back can have left another choice
        setSource(only);
        if (chosenStart === 'table') setStep({ at: 'pick' });
        else edit(null);
      }}
      onClose={() => void requestClose()}
    />
  );
}

const CHOICES: { value: Start; title: string; text: string; Icon: typeof TableIcon; isNew?: boolean }[] = [
  {
    value: 'table',
    title: 'From a table',
    text: 'Pick a table of the connection that is not in the model yet. Fields, data types and keys come from the database catalog. No AI call.',
    Icon: TableIcon,
  },
  {
    value: 'query',
    title: 'From a query',
    text: 'Write one read-only SELECT that joins or stacks tables of the connection. Describe what you need and AI drafts the query, or write it yourself. Test it before you continue.',
    Icon: QueryIcon,
    isNew: true,
  },
  {
    value: 'hand',
    title: 'By hand',
    text: 'Start from an empty table. Type the name, the source and the fields yourself, in a form or in YAML.',
    Icon: HandIcon,
  },
];

function ChooseStart({ notice, subtitle, hasConnection, withQuery, start, onStart, onContinue, onClose }: { notice?: ReactNode; subtitle: string; hasConnection: boolean; withQuery: boolean; start: Start; onStart: (s: Start) => void; onContinue: () => void; onClose: () => void }) {
  const { isPhone } = useBreakpoint();
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="add-dataset-title">
      <Box component="header" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: { xs: 2, sm: 3 }, pt: 2, pb: 1.5 }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Typography id="add-dataset-title" component="h2" variant="h6">
            Add table
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
            {subtitle}
          </Typography>
        </Box>
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      <DialogContent dividers>
        {notice && <Box sx={{ mb: 2 }}>{notice}</Box>}
        <RadioGroup aria-label="How to start" value={start} onChange={(e) => onStart(e.target.value as Start)} sx={{ gap: 2 }}>
          {CHOICES.filter((c) => c.value !== 'query' || withQuery).map(({ value, title, text, Icon, isNew }) => {
            const on = start === value;
            const off = value !== 'hand' && !hasConnection;
            return (
              <Box
                component="label"
                key={value}
                sx={{
                  display: 'flex',
                  gap: 2,
                  alignItems: 'flex-start',
                  p: 2,
                  border: 1,
                  borderRadius: 1,
                  borderColor: on ? 'primary.main' : 'divider',
                  bgcolor: on ? (t: Theme) => alpha(t.palette.primary.main, 0.12) : undefined,
                  cursor: off ? 'default' : 'pointer',
                  opacity: off ? 0.6 : 1,
                }}
              >
                <Box
                  aria-hidden
                  sx={{ display: 'grid', placeItems: 'center', width: 40, height: 40, flexShrink: 0, borderRadius: 1, color: on ? 'primary.main' : 'text.secondary', bgcolor: on ? (t: Theme) => alpha(t.palette.primary.main, 0.18) : 'action.hover' }}
                >
                  <Icon />
                </Box>
                <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
                  <Typography component="span" variant="subtitle1" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600 }}>
                    {title}
                    {isNew && <Chip component="span" size="small" color="secondary" variant="outlined" label="New" />}
                  </Typography>
                  <Typography component="span" variant="body2" color="text.secondary">
                    {off ? (value === 'query' ? 'The connection of this model was deleted, so a query cannot be run.' : 'The connection of this model was deleted, so its tables cannot be listed.') : text}
                  </Typography>
                </Box>
                <Radio value={value} disabled={off} sx={{ width: 44, height: 44, mt: -1, mr: -1 }} />
              </Box>
            );
          })}
        </RadioGroup>
        <Alert severity="info" sx={{ mt: 2 }}>
          The table starts as <strong>Needs review</strong> and <strong>Not checked</strong>, like a generated one. You can ask AI to draft descriptions in the editor.
        </Alert>
        {withQuery && (
          <Alert severity="info" sx={{ mt: 1.5 }}>
            Tables that hold <strong>different things</strong> (orders, customers, products) are better as one table each, connected by relationships.
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ px: { xs: 2, sm: 3 }, py: 1.5, '& .MuiButton-root': { minHeight: 44 } }}>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={onContinue}>
          Continue
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function TableLoader({ modelId, table, choice, onLoaded, onOther, onClose }: { modelId: string; table: string; choice?: SourceChoice; onLoaded: (draft: TableDraft) => void; onOther?: () => void; onClose: () => void }) {
  const { isPhone } = useBreakpoint();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    datasetFromTable(modelId, table, choice)
      .then((d) => live && onLoaded({ ...d, table }))
      .catch((err) => live && setError(tablesErrorMessage(err)));
    return () => {
      live = false;
    };
  }, [modelId, table, choice, attempt, onLoaded]);
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md" fullScreen={isPhone} aria-labelledby="table-loader-title">
      <DialogContent>
        <Typography id="table-loader-title" component="h2" variant="h6" sx={{ mb: 2, overflowWrap: 'anywhere' }}>
          {error ? `The table of ${table} could not be made` : `Reading ${table} from the database catalog`}
        </Typography>
        {error ? <ErrorBanner error={error} onRetry={() => setAttempt((a) => a + 1)} /> : <ListSkeleton rows={6} />}
      </DialogContent>
      <DialogActions sx={{ '& .MuiButton-root': { minHeight: 44 } }}>
        {error && onOther && <Button onClick={onOther}>Choose another table</Button>}
        <Button onClick={onClose}>Cancel</Button>
      </DialogActions>
    </Dialog>
  );
}
