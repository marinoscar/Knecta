/**
 * Confirm a regeneration (SMQ.16): regenerate datasets, retry failed tables
 * or add new tables. It says what is kept (accepted and edited elements; the
 * new version becomes a proposal), takes optional instructions and whether
 * metrics are proposed again, and starts the run. Errors from the API are
 * shown in words, by code.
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
import { useBreakpoint } from '../../../ui';
import {
  MAX_INSTRUCTIONS,
  regenerationErrorMessage,
  type OutstandingFailedTable,
  type RegenerationRequest,
  type RegenerationScope,
} from '../../../services/semanticModelRegeneration';
import { reasonSentence } from '../review/reasonSentences';

/** What a caller asks to regenerate; the dialog adds instructions and metrics. */
export interface RegenerationTarget {
  scope: RegenerationScope;
  datasets?: string[];
  tables?: string[];
}

export interface RegenerateDialogProps {
  target: RegenerationTarget | null;
  /** Outstanding failed tables: listed with a checkbox each for `failed_tables`. */
  failedTables?: OutstandingFailedTable[];
  onClose: () => void;
  /** Starts the run; a rejected promise is shown in the dialog. */
  onConfirm: (request: RegenerationRequest) => Promise<void>;
}

const list = (items: string[]) => (items.length <= 3 ? items.join(', ') : `${items.slice(0, 3).join(', ')} and ${items.length - 3} more`);

export function regenerationTitle(target: RegenerationTarget): string {
  if (target.scope === 'datasets') {
    const ds = target.datasets ?? [];
    return ds.length === 1 ? `Regenerate ${ds[0]}` : `Regenerate ${ds.length} datasets`;
  }
  if (target.scope === 'failed_tables') {
    const t = target.tables ?? [];
    return t.length === 1 ? `Retry ${t[0]}` : 'Retry failed tables';
  }
  const t = target.tables ?? [];
  return t.length === 1 ? `Add ${t[0]}` : `Add ${t.length} new tables`;
}

const CONFIRM_LABEL: Record<RegenerationScope, string> = {
  datasets: 'Regenerate',
  failed_tables: 'Retry',
  new_tables: 'Add tables',
};

export function RegenerateDialog({ target, failedTables = [], onClose, onConfirm }: RegenerateDialogProps) {
  const { isPhone } = useBreakpoint();
  const [instructions, setInstructions] = useState('');
  const [includeMetrics, setIncludeMetrics] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failedRef = useRef(failedTables);
  failedRef.current = failedTables;

  // A new target starts clean; a retry of every failed table starts with all ticked
  useEffect(() => {
    if (!target) return;
    setInstructions('');
    setIncludeMetrics(false);
    setError(null);
    setBusy(false);
    setSelected(target.scope === 'failed_tables' ? target.tables ?? failedRef.current.map((t) => t.table) : []);
  }, [target]);

  if (!target) return null;
  const isFailed = target.scope === 'failed_tables';
  const pickFailed = isFailed && !(target.tables && target.tables.length === 1);
  const tooLong = instructions.length > MAX_INSTRUCTIONS;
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
    };
    try {
      await onConfirm(request);
    } catch (err) {
      setError(regenerationErrorMessage(err));
      setBusy(false);
    }
  };

  const scopeSentence =
    target.scope === 'datasets'
      ? `Only ${list(target.datasets ?? [])} ${target.datasets?.length === 1 ? 'is' : 'are'} generated again, with the relationships that touch ${target.datasets?.length === 1 ? 'it' : 'them'}. Other datasets are not changed.`
      : target.scope === 'new_tables'
        ? `${list(target.tables ?? [])} ${target.tables?.length === 1 ? 'is' : 'are'} profiled, described and added to the model as new datasets waiting for review, with the relationships that connect ${target.tables?.length === 1 ? 'it' : 'them'} to the model.`
        : 'Each table that failed is generated again. A table that succeeds becomes a dataset waiting for review and leaves the failed list.';

  return (
    <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth="sm" fullScreen={isPhone} aria-labelledby="regenerate-dialog-title">
      <DialogTitle id="regenerate-dialog-title" sx={{ overflowWrap: 'anywhere' }}>
        {regenerationTitle(target)}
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
              Tables to retry
            </Typography>
            {failedTables.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No failed tables are left to retry.
              </Typography>
            ) : (
              <FormGroup>
                {failedTables.map((t) => (
                  <FormControlLabel
                    key={t.table}
                    sx={{ alignItems: 'flex-start', minHeight: 44, mr: 0 }}
                    control={
                      <Checkbox
                        checked={selected.includes(t.table)}
                        onChange={(e) => setSelected((s) => (e.target.checked ? [...s, t.table] : s.filter((x) => x !== t.table)))}
                        sx={{ width: 44, height: 44 }}
                      />
                    }
                    label={
                      <Box sx={{ pt: 1.25, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
                          {t.table}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {reasonSentence(t.reasonCode)}
                        </Typography>
                      </Box>
                    }
                  />
                ))}
              </FormGroup>
            )}
          </Box>
        )}

        <TextField
          label="Instructions for this run (optional)"
          multiline
          minRows={3}
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          error={tooLong}
          helperText={tooLong ? `At most ${MAX_INSTRUCTIONS.toLocaleString('en-US')} characters` : `${instructions.length.toLocaleString('en-US')} / ${MAX_INSTRUCTIONS.toLocaleString('en-US')}`}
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
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions sx={{ flexDirection: { xs: 'column-reverse', sm: 'row' }, gap: 1, px: 3, pb: 2, '& > :not(style) ~ :not(style)': { ml: { xs: 0, sm: 1 } } }}>
        <Button onClick={onClose} disabled={busy} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
          Cancel
        </Button>
        <Button variant="contained" onClick={() => void submit()} disabled={busy || tooLong || nothing} sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}>
          {busy ? 'Starting…' : CONFIRM_LABEL[target.scope]}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
