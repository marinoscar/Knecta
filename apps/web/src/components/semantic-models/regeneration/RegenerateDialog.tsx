/**
 * Confirm a regeneration (SMQ.16): regenerate datasets, retry failed tables
 * or add new tables. It says what is kept (accepted and edited elements; the
 * new version becomes a proposal), takes optional instructions and whether
 * metrics are proposed again, and starts the run. Errors from the API are
 * shown in words, by code.
 *
 * SMS.3 (mock 05): one line names the context the run reads ("Model's
 * context · edited by …") with the small Context button. An override for this
 * run sends `contextMode: "override"` and `context`; "Save as the model's
 * context" adds `saveContext: true` (the API saves it with the run).
 */
import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  FormGroup,
  TextField,
  Typography,
} from '@mui/material';
import { useBreakpoint, useDisplayTimeZone } from '../../../ui';
import {
  regenerationErrorMessage,
  type OutstandingFailedTable,
  type RegenerationRequest,
  type RegenerationScope,
} from '../../../services/semanticModelRegeneration';
import type { SemanticModelSource, TableRequest } from '../../../types';
import { failedTableRequest, requestId, requestLabel, scopeLabel } from '../modelSources';
import { EntryName, failedNoun, queryDatasetOf } from '../queryEntries';
import { ProviderPageLink } from '../runs/ProviderPageLink';
import { queryReasonSentence, reasonSentence } from '../review/reasonSentences';
import { useCanOpenLlmProviders } from '../../../hooks/useCanOpenLlmProviders';
import { contextSummary, getGenerationContext, type GenerationContext } from '../../../services/semanticModelSuggestions';
import { ContextButton } from '../context/ContextButton';
import { GenerationContextDialog } from '../context/GenerationContextDialog';
import { useModelContextInfo } from '../context/modelContextInfo';

/** Scopes a person confirms here; an update after a context change is chosen where the context is saved. */
type ConfirmedScope = Exclude<RegenerationScope, 'context_change'>;

/** What a caller asks to regenerate; the dialog adds instructions and metrics. */
export interface RegenerationTarget {
  scope: ConfirmedScope;
  datasets?: string[];
  tables?: TableRequest[];
}

export interface RegenerateDialogProps {
  /** The model: with it the dialog shows the context line and its button. */
  modelId?: string;
  target: RegenerationTarget | null;
  /** Outstanding failed tables: listed with a checkbox each for `failed_tables`. */
  failedTables?: OutstandingFailedTable[];
  /** The sources of the model: with several, a table is named with its connection. */
  sources?: readonly SemanticModelSource[];
  onClose: () => void;
  /** Starts the run; a rejected promise is shown in the dialog. */
  onConfirm: (request: RegenerationRequest) => Promise<void>;
}

const list = (items: string[]) => (items.length <= 3 ? items.join(', ') : `${items.slice(0, 3).join(', ')} and ${items.length - 3} more`);

/** `failed`: the outstanding failures, which a retry of all of them (no `tables`) is about. */
export function regenerationTitle(target: RegenerationTarget, sources?: readonly SemanticModelSource[], failed: readonly OutstandingFailedTable[] = []): string {
  if (target.scope === 'datasets') {
    const ds = target.datasets ?? [];
    return ds.length === 1 ? `Regenerate ${ds[0]}` : `Regenerate ${ds.length} datasets`;
  }
  if (target.scope === 'failed_tables') {
    const t = target.tables ?? [];
    if (t.length === 1) return `Retry ${requestLabel(t[0], sources)}`;
    // A query dataset is asked for by the name a run gives it (a string); a table of a named source is never one
    return `Retry failed ${target.tables ? failedNoun(t.map((x) => (typeof x === 'string' ? x : x.table))) : failedNoun(failed)}`;
  }
  const t = target.tables ?? [];
  return t.length === 1 ? `Add ${requestLabel(t[0], sources)}` : `Add ${t.length} new tables`;
}

const CONFIRM_LABEL: Record<ConfirmedScope, string> = {
  datasets: 'Regenerate',
  failed_tables: 'Retry',
  new_tables: 'Add tables',
};

export function RegenerateDialog({ modelId, target, failedTables = [], sources, onClose, onConfirm }: RegenerateDialogProps) {
  // The context summary holds a date in the display zone
  useDisplayTimeZone();
  const { isPhone } = useBreakpoint();
  const info = useModelContextInfo();
  const [ctx, setCtx] = useState<GenerationContext | null>(null);
  const [override, setOverride] = useState<string | null>(null);
  const [saveContext, setSaveContext] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [includeMetrics, setIncludeMetrics] = useState(false);
  const [selected, setSelected] = useState<TableRequest[]>([]);
  const canOpenProviders = useCanOpenLlmProviders();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failedRequests = failedTables.map((t) => failedTableRequest(t, sources));
  const failedRef = useRef(failedRequests);
  failedRef.current = failedRequests;

  // A new target starts clean; a retry of every failed table starts with all ticked
  useEffect(() => {
    if (!target) return;
    setInstructions('');
    setIncludeMetrics(false);
    setError(null);
    setBusy(false);
    setSelected(target.scope === 'failed_tables' ? target.tables ?? failedRef.current : []);
    setOverride(null);
    setSaveContext(false);
    setContextOpen(false);
  }, [target]);

  // The context line: who saved the model's context
  useEffect(() => {
    if (!target || !modelId) return;
    let live = true;
    setCtx(null);
    getGenerationContext(modelId)
      .then((c) => live && setCtx(c))
      .catch(() => live && setCtx(null));
    return () => {
      live = false;
    };
  }, [target, modelId]);

  if (!target) return null;
  const isFailed = target.scope === 'failed_tables';
  const pickFailed = isFailed && !(target.tables && target.tables.length === 1);
  const nothing = isFailed && selected.length === 0;

  const submit = async () => {
    setBusy(true);
    setError(null);
    const request: RegenerationRequest = {
      scope: target.scope,
      ...(target.scope === 'datasets' ? { datasets: target.datasets } : {}),
      ...(target.scope === 'new_tables' ? { tables: target.tables } : {}),
      ...(isFailed ? { tables: selected } : {}),
      ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
      includeMetrics,
      ...(override !== null ? { contextMode: 'override' as const, context: override, ...(saveContext ? { saveContext: true } : {}) } : {}),
    };
    try {
      await onConfirm(request);
    } catch (err) {
      setError(regenerationErrorMessage(err, canOpenProviders, sources));
      setBusy(false);
    }
  };

  const scopeSentence =
    target.scope === 'datasets'
      ? `Only ${list(target.datasets ?? [])} ${target.datasets?.length === 1 ? 'is' : 'are'} generated again, with the relationships that touch ${target.datasets?.length === 1 ? 'it' : 'them'}. Other datasets are not changed.`
      : target.scope === 'new_tables'
        ? `${list((target.tables ?? []).map((t) => requestLabel(t, sources)))} ${target.tables?.length === 1 ? 'is' : 'are'} profiled, described and added to the model as new datasets waiting for review, with the relationships that connect ${target.tables?.length === 1 ? 'it' : 'them'} to the model.`
        : 'Each table that failed is generated again. A table that succeeds becomes a dataset waiting for review and leaves the failed list. A dataset from a query is described again from the result of its query; the query itself is kept.';

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="regenerate-dialog-title">
      <DialogTitle id="regenerate-dialog-title" sx={{ overflowWrap: 'anywhere' }}>
        {regenerationTitle(target, sources, failedTables)}
      </DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Typography variant="body2">{scopeSentence}</Typography>
        <Box component="ul" sx={{ m: 0, pl: 2.5, display: 'flex', flexDirection: 'column', gap: 0.5 }} aria-label="What happens to your review">
          <Typography component="li" variant="body2">
            Elements you accepted or edited are kept as they are. Where the run produces something different, the new version is offered as a proposal you can compare, then apply or dismiss.
          </Typography>
          <Typography component="li" variant="body2">
            Elements still waiting for review, and that nobody edited, are replaced by the new version.
          </Typography>
          <Typography component="li" variant="body2">
            Rejected elements stay rejected. Nothing is deleted: an element the run no longer produces, or a field whose column is gone, stays and is flagged.
          </Typography>
        </Box>

        {pickFailed && (
          <Box component="fieldset" sx={{ border: 0, m: 0, p: 0 }}>
            <Typography component="legend" variant="subtitle2" sx={{ mb: 0.5 }}>
              {failedNoun(failedTables) === 'tables' ? 'Tables to retry' : failedNoun(failedTables) === 'queries' ? 'Datasets to retry' : 'Tables and queries to retry'}
            </Typography>
            {failedTables.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No failed tables are left to retry.
              </Typography>
            ) : (
              <FormGroup>
                {failedTables.map((t, i) => {
                  const request = failedRequests[i];
                  const id = requestId(request);
                  const where = scopeLabel(t, sources);
                  return (
                    <FormControlLabel
                      key={id}
                      sx={{ alignItems: 'flex-start', minHeight: 44, mr: 0 }}
                      control={
                        <Checkbox
                          checked={selected.some((s) => requestId(s) === id)}
                          onChange={(e) => setSelected((s) => (e.target.checked ? [...s, request] : s.filter((x) => requestId(x) !== id)))}
                          sx={{ width: 44, height: 44 }}
                        />
                      }
                      label={
                        <Box sx={{ pt: 1.25, minWidth: 0 }}>
                          <Typography variant="body2" component="div">
                            <EntryName entry={t} />
                          </Typography>
                          <Typography variant="caption" color="text.secondary">
                            {where && `${where} · `}
                            {queryDatasetOf(t) === null ? reasonSentence(t.reasonCode, { canOpenProviders }) : queryReasonSentence(t.reasonCode, { canOpenProviders })}
                          </Typography>
                        </Box>
                      }
                    />
                  );
                })}
              </FormGroup>
            )}
          </Box>
        )}

        {modelId && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
            <ContextButton overridden={override !== null} onClick={() => setContextOpen(true)} />
            <Typography variant="body2" color="text.secondary" data-testid="regenerate-context-line" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {contextSummary(ctx, override)}
              {override !== null && saveContext ? ' · saved as the model\u2019s context when the run starts' : ''}
            </Typography>
          </Box>
        )}
        <TextField
          label="Instructions for this run (optional)"
          multiline
          minRows={3}
          maxRows={12}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="For example: amounts are in cents; status codes follow the order lifecycle."
        />
        <FormControlLabel
          sx={{ minHeight: 44, alignItems: 'flex-start', mr: 0 }}
          control={<Checkbox checked={includeMetrics} onChange={(e) => setIncludeMetrics(e.target.checked)} sx={{ width: 44, height: 44 }} />}
          label={
            <Box sx={{ pt: 1.25 }}>
              <Typography variant="body2">Propose metrics again</Typography>
              <Typography variant="caption" color="text.secondary">
                Off: the model&apos;s metrics are left as they are.
              </Typography>
            </Box>
          }
        />
        <Typography variant="body2" color="text.secondary">
          The run calls the language model and uses tokens. Ontologies built from this model become out of date when it changes; the run report names them.
        </Typography>
        {error && (
          <Alert severity="error" role="alert">
            <ProviderPageLink text={error} />
          </Alert>
        )}
        {modelId && (
          <GenerationContextDialog
            open={contextOpen}
            modelId={modelId}
            modelName={info?.modelName}
            purpose="request"
            override={override}
            canEdit
            onClose={() => setContextOpen(false)}
            onApply={(choice) => {
              setOverride(choice.override);
              setSaveContext(choice.override !== null && choice.save);
              setContextOpen(false);
            }}
          />
        )}
      </DialogContent>
      <DialogActions sx={{ flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, px: 3, pb: 2, '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } } }}>
        <Button onClick={onClose} disabled={busy} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void submit()} disabled={busy || nothing} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
          {busy ? 'Starting…' : CONFIRM_LABEL[target.scope]}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
