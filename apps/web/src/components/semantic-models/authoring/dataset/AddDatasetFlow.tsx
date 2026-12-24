/**
 * "Add dataset" (#623): choose how to start (mock 01), pick a table (mock 02),
 * then the dataset editor. `table` skips to the editor with that table
 * ("Add without AI" of the schema changes).
 *
 * The connection comes first (#647) when there is one to choose: the model
 * has several, or the person may read connections and add from another one.
 * A choice goes with every request about the new dataset.
 */
import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, IconButton, Radio, RadioGroup, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { Close as CloseIcon, Edit as HandIcon, TableChartOutlined as TableIcon } from '@mui/icons-material';
import { datasetFromTable, tablesErrorMessage } from '../../../../services/semanticModelAuthoring';
import { ErrorBanner, ListSkeleton, useBreakpoint } from '../../../../ui';
import type { SaveOutcome } from '../saveSequence';
import { DatasetEditor, type TableDraft } from './DatasetEditor';
import type { SemanticModelSource, SourceChoice } from '../../../../types';
import { severalSources, type TableScope } from '../../modelSources';
import { modelSourceOfEntry, type ModelSource } from './modelSource';
import { SourceStep } from './SourceStep';
import { TablePicker } from './TablePicker';

type Start = 'table' | 'hand';
type Step = { at: 'choose' } | { at: 'source' } | { at: 'pick' } | { at: 'load'; table: string } | { at: 'edit'; draft: TableDraft | null };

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
}

export function AddDatasetFlow({ modelId, modelVersion, document, modelName, source: only, sources = [], canReadConnections = false, table, tableScope, onSaved, onClose, onReload }: AddDatasetFlowProps) {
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
  const asksSource = several || (start === 'table' && canReadConnections && listed);
  const edit = useCallback((draft: TableDraft | null) => setStep({ at: 'edit', draft }), []);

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
  if (step.at === 'pick' && source) return <TablePicker modelId={modelId} source={source} onUse={edit} onBack={() => setStep({ at: asksSource ? 'source' : 'choose' })} onClose={onClose} />;
  if (step.at === 'source')
    return (
      <SourceStep
        sources={sources}
        canReadConnections={canReadConnections}
        chosen={source}
        onContinue={(chosen) => {
          setSource(chosen);
          if (start === 'table') setStep({ at: 'pick' });
          else edit(null);
        }}
        onBack={() => setStep({ at: 'choose' })}
        onClose={onClose}
      />
    );
  return (
    <ChooseStart
      subtitle={several ? `${modelName} · ${sources.length} connections` : only ? `${modelName} · connection ${only.connectionName}` : modelName}
      hasConnection={hasConnection}
      start={start}
      onStart={setStart}
      onContinue={() => {
        if (asksSource) return setStep({ at: 'source' });
        // Going back can have left another choice
        setSource(only);
        if (start === 'table') setStep({ at: 'pick' });
        else edit(null);
      }}
      onClose={onClose}
    />
  );
}

const CHOICES: { value: Start; title: string; text: string; Icon: typeof TableIcon }[] = [
  {
    value: 'table',
    title: 'From a table',
    text: 'Pick a table of the connection that is not in the model yet. Fields, data types and keys come from the database catalog. No AI call.',
    Icon: TableIcon,
  },
  {
    value: 'hand',
    title: 'By hand',
    text: 'Start from an empty dataset. Type the name, the source and the fields yourself, in a form or in YAML.',
    Icon: HandIcon,
  },
];

function ChooseStart({ subtitle, hasConnection, start, onStart, onContinue, onClose }: { subtitle: string; hasConnection: boolean; start: Start; onStart: (s: Start) => void; onContinue: () => void; onClose: () => void }) {
  const { isPhone } = useBreakpoint();
  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="add-dataset-title">
      <Box component="header" sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, px: { xs: 2, sm: 3 }, pt: 2, pb: 1.5 }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Typography id="add-dataset-title" component="h2" variant="h6">
            Add dataset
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
        <RadioGroup aria-label="How to start" value={start} onChange={(e) => onStart(e.target.value as Start)} sx={{ gap: 2 }}>
          {CHOICES.map(({ value, title, text, Icon }) => {
            const on = start === value;
            const off = value === 'table' && !hasConnection;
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
                  <Typography component="span" variant="subtitle1" sx={{ display: 'block', fontWeight: 600 }}>
                    {title}
                  </Typography>
                  <Typography component="span" variant="body2" color="text.secondary">
                    {off ? 'The connection of this model was deleted, so its tables cannot be listed.' : text}
                  </Typography>
                </Box>
                <Radio value={value} disabled={off} sx={{ width: 44, height: 44, mt: -1, mr: -1 }} />
              </Box>
            );
          })}
        </RadioGroup>
        <Alert severity="info" sx={{ mt: 2 }}>
          The dataset starts as <strong>Needs review</strong> and <strong>Not checked</strong>, like a generated one. You can ask AI to draft descriptions in the editor.
        </Alert>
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
          {error ? `The dataset of ${table} could not be made` : `Reading ${table} from the database catalog`}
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
