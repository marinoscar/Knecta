/**
 * The side panel of one metric (SMQ.11, mock 1): expression, question, dry
 * run (its outcome and timing: the API stores no warehouse value), each check with its outcome, the plain reason sentence, synonyms, and
 * Accept, Reject, Reopen (SMS.7), Check again (#563), Edit and View YAML.
 * Write buttons only with `semantic_models:write`. A metric whose formula does
 * not run on the data source cannot be accepted or restored: the panel says why. The page puts it beside the list from `md` up and
 * in a full-screen drawer on a phone.
 */
import { useId } from 'react';
import { Alert, Box, Button, Chip, CircularProgress, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import type { ModelElement } from '../../../services/semanticModelElements';
import { numberFormatWords } from '../authoring/numberFormatValue';
import { WarehouseAction } from '../../access/WarehouseAccess';
import { MetricCheckList } from './MetricCheckList';
import { CheckOutcome, CodeText, PanelField, PanelStatus, ReopenButton, ReviewStatusChip } from './ReviewParts';
import { dryRunText, dryRunWaitsForQuery, metricChecks, metricDoesNotRun, metricDryRun, metricReasonCode, metricRepaired, metricVerdictSentence, REPAIRED_TEXT } from './metricEvidence';
import { QUERY_DATASET_NOT_SUPPORTED_YET, reasonSentence } from './reasonSentences';
import { WhereFrom } from './WhereFrom';

export interface MetricPanelProps {
  modelId: string;
  metric: ModelElement;
  canWrite: boolean;
  /** A write is in flight: the buttons wait. */
  busy?: boolean;
  /** The checks of this metric are running again. */
  rechecking?: boolean;
  onAccept: () => void;
  onReject: () => void;
  /** SMS.7: back to "needs review"; shown for an accepted or rejected metric. */
  onReopen?: () => void;
  onEdit: () => void;
  /** #563: run the checks and the dry run again. */
  onRecheck: () => void;
  /** The checks cannot run: no access to a connection of the metric. */
  recheckBlocked?: boolean;
  onViewYaml: () => void;
  onClose: () => void;
  /** The heading's id, for the drawer's accessible name. */
  headingId?: string;
  /** SMQ.16: the "New version available" notice, when a regenerated version waits. */
  proposalSlot?: React.ReactNode;
  /** #1174: "History of this metric". */
  historySlot?: React.ReactNode;
}

/** Why Accept, and Reopen of a rejected metric, are disabled. */
const DOES_NOT_RUN = 'This formula does not run on the data source, so it cannot be used. Check it again, or regenerate its dataset.';
const DOES_NOT_RUN_IN_MODEL = 'This formula does not run on the data source, but it is in the model, so answers that use it can fail.';
const CHECK_AGAIN_CONVERTS = 'Check again also converts syntax the data source does not support, when it can.';

/** Where a metric is declared. */
export function metricScope(metric: Pick<ModelElement, 'dataset'>): string {
  return metric.dataset ? `Dataset metric · ${metric.dataset}` : 'Model metric';
}

function DryRunText({ metric }: { metric: ModelElement }) {
  const dry = metricDryRun(metric.evidence);
  if (dry?.status !== 'passed' && dryRunWaitsForQuery(metric.evidence, metric.reasonCode)) {
    return (
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <CheckOutcome status="inconclusive" />
        <Typography variant="body2" sx={{ flex: '1 1 200px', minWidth: 0 }}>
          {reasonSentence(QUERY_DATASET_NOT_SUPPORTED_YET)}
        </Typography>
      </Box>
    );
  }
  if (!dry || dry.status === 'not_checked') return <Typography variant="body2" color="text.secondary">Not run</Typography>;
  if (dry.status === 'passed') {
    return (
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
        <CheckOutcome status="passed" />
        <Typography variant="body2">{dryRunText(dry)}</Typography>
      </Box>
    );
  }
  const sentence = reasonSentence(dry.reasonCode) ?? (dry.status === 'failed' ? 'The dry run failed.' : 'The dry run could not run.');
  return (
    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
      <CheckOutcome status={dry.status} />
      <Typography variant="body2">{sentence}</Typography>
    </Box>
  );
}

export function MetricPanel({ modelId, metric, canWrite, busy = false, rechecking = false, onAccept, onReject, onReopen, onEdit, onRecheck, recheckBlocked = false, onViewYaml, onClose, headingId, proposalSlot, historySlot }: MetricPanelProps) {
  const checks = metricChecks(metric.evidence);
  const verdict = metricVerdictSentence(metric);
  const synonyms = metric.summary.synonyms ?? [];
  const notInModel = !metric.inModel;
  const reasonId = useId();
  const doesNotRun = metricDoesNotRun(metric);
  const wait = busy || rechecking;
  const describedBy = doesNotRun ? reasonId : undefined;
  // A reader sees the warning only while the metric is in the model; a writer also sees why Accept is disabled
  const warning = [
    metric.inModel ? DOES_NOT_RUN_IN_MODEL : null,
    canWrite && !metric.inModel ? DOES_NOT_RUN : null,
    canWrite && metric.inModel ? `${metric.reviewStatus === 'accepted' ? '' : 'It cannot be accepted like this. '}Edit it and check it again, or reject it.` : null,
    canWrite ? CHECK_AGAIN_CONVERTS : null,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }} aria-busy={rechecking}>
      <Box sx={{ display: 'flex', flexWrap: { xs: 'wrap', sm: 'nowrap' }, gap: 1, alignItems: 'flex-start' }}>
        <Box sx={{ flex: '1 1 0', minWidth: 0 }}>
          <Typography id={headingId} variant="h6" component="h2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
            {metric.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {metricScope(metric)}
          </Typography>
        </Box>
        <PanelStatus>
          <ReviewStatusChip reviewStatus={metric.reviewStatus} checkStatus={metric.checkStatus} />
        </PanelStatus>
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44, mt: -1, mr: -1 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      {proposalSlot}

      <PanelField label={<>Expression (Ossie <code>expression</code>)</>}>
        {metric.summary.expression ? <CodeText block>{metric.summary.expression}</CodeText> : <Typography variant="body2" color="text.secondary">No expression</Typography>}
        {metricRepaired(metric.evidence) && (
          <Typography variant="caption" component="p" color="text.secondary" sx={{ mt: 0.5 }}>
            {REPAIRED_TEXT}
          </Typography>
        )}
      </PanelField>

      <PanelField label="Number format">
        <Typography variant="body2" color={metric.summary.numberFormat ? 'text.primary' : 'text.secondary'}>
          {numberFormatWords(metric.summary.numberFormat) ?? 'Automatic'}
        </Typography>
      </PanelField>

      <PanelField label="Question it answers">
        <Typography variant="body2" color={metric.summary.question ? 'text.primary' : 'text.secondary'}>
          {metric.summary.question ?? 'No business question given'}
        </Typography>
      </PanelField>

      {metric.summary.description && (
        <PanelField label="Description">
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{metric.summary.description}</Typography>
        </PanelField>
      )}

      <PanelField label="Dry run on the warehouse">
        <DryRunText metric={metric} />
      </PanelField>

      <PanelField label="Checks">
        {checks.length === 0 ? (
          <Typography variant="body2" color="text.secondary">
            {metric.checkStatus === 'not_checked' && metricReasonCode(metric) === 'cross_source_metric'
              ? 'None.'
              : metric.checkStatus === 'not_checked'
                ? 'Not checked yet. The checks run when the model is generated, and with Check again.' : 'No check details were recorded.'}
          </Typography>
        ) : (
          <MetricCheckList checks={checks} evidence={metric.evidence} reasonCode={metric.reasonCode} />
        )}
      </PanelField>

      {verdict && (
        <Box role="note" data-reason={metricReasonCode(metric) ?? undefined} sx={{ bgcolor: 'action.hover', border: 1, borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1 }}>
          <Typography variant="body2">{verdict}</Typography>
        </Box>
      )}

      <PanelField label={<>Synonyms (Ossie <code>ai_context.synonyms</code>)</>}>
        {synonyms.length === 0 ? (
          <Typography variant="body2" color="text.secondary">None</Typography>
        ) : (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
            {synonyms.map((s) => (
              <Chip key={s} size="small" label={s} variant="outlined" />
            ))}
          </Box>
        )}
      </PanelField>

      <WhereFrom modelId={modelId} element={metric} />

      {doesNotRun && warning && (
        <Alert severity="warning" role="note" id={reasonId} aria-label="This metric does not run">
          {warning}
        </Alert>
      )}

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        {canWrite && metric.reviewStatus !== 'accepted' && (
          <Button variant="contained" onClick={onAccept} disabled={wait || doesNotRun} aria-describedby={describedBy}>
            Accept
          </Button>
        )}
        {canWrite && metric.reviewStatus !== 'rejected' && (
          <Button variant="outlined" color="error" onClick={onReject} disabled={wait}>
            Reject
          </Button>
        )}
        {canWrite && onReopen && (
          <ReopenButton
            reviewStatus={metric.reviewStatus}
            onClick={onReopen}
            // Reopening a rejected metric puts it back into the model
            disabled={wait || (doesNotRun && metric.reviewStatus === 'rejected')}
            aria-describedby={metric.reviewStatus === 'rejected' ? describedBy : undefined}
          />
        )}
        {canWrite && (
          <WarehouseAction blocked={recheckBlocked}>
            <Button variant="outlined" onClick={onRecheck} disabled={wait} startIcon={rechecking ? <CircularProgress size={16} aria-hidden /> : undefined}>
              {rechecking ? 'Checking…' : 'Check again'}
            </Button>
          </WarehouseAction>
        )}
        {canWrite && (
          <Tooltip title={notInModel ? `A rejected metric is not in the model.${doesNotRun ? '' : ' Accept it before editing.'}` : ''}>
            <span>
              <Button variant="outlined" onClick={onEdit} disabled={wait || notInModel}>
                Edit
              </Button>
            </span>
          </Tooltip>
        )}
        <Tooltip title={notInModel ? `A rejected metric is not in the model YAML.${doesNotRun ? '' : ' Accept it to see it there.'}` : ''}>
          <span>
            <Button variant="outlined" onClick={onViewYaml} disabled={notInModel}>
              View YAML
            </Button>
          </span>
        </Tooltip>
        {historySlot}
      </Box>
    </Stack>
  );
}
