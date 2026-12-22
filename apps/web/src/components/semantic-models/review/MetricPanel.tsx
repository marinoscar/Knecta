/**
 * The side panel of one metric (SMQ.11, mock 1): expression, question, dry
 * run (its outcome and timing: the API stores no warehouse value), each check with its outcome, the plain reason sentence, synonyms, and
 * Accept, Reject, Reopen (SMS.7), Edit and View YAML. Write buttons only with
 * `semantic_models:write`. The page puts it beside the list from `md` up and
 * in a full-screen drawer on a phone.
 */
import { Box, Button, Chip, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import type { ModelElement } from '../../../services/semanticModelElements';
import { CheckOutcome, CodeText, PanelField, ReopenButton, ReviewStatusChip } from './ReviewParts';
import { dryRunText, metricChecks, metricDryRun, metricReasonCode, metricReasonParams, metricVerdictSentence } from './metricEvidence';
import { reasonSentence } from './reasonSentences';

export interface MetricPanelProps {
  metric: ModelElement;
  canWrite: boolean;
  /** A write is in flight: the buttons wait. */
  busy?: boolean;
  onAccept: () => void;
  onReject: () => void;
  /** SMS.7: back to "needs review"; shown for an accepted or rejected metric. */
  onReopen?: () => void;
  onEdit: () => void;
  onViewYaml: () => void;
  onClose: () => void;
  /** The heading's id, for the drawer's accessible name. */
  headingId?: string;
  /** SMQ.16: the "New version available" notice, when a regenerated version waits. */
  proposalSlot?: React.ReactNode;
}

/** Where a metric is declared. */
export function metricScope(metric: Pick<ModelElement, 'dataset'>): string {
  return metric.dataset ? `Dataset metric · ${metric.dataset}` : 'Model metric';
}

function DryRunText({ metric }: { metric: ModelElement }) {
  const dry = metricDryRun(metric.evidence);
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

export function MetricPanel({ metric, canWrite, busy = false, onAccept, onReject, onReopen, onEdit, onViewYaml, onClose, headingId, proposalSlot }: MetricPanelProps) {
  const checks = metricChecks(metric.evidence);
  const verdict = metricVerdictSentence(metric);
  const synonyms = metric.summary.synonyms ?? [];
  const notInModel = !metric.inModel;

  return (
    <Stack spacing={2} sx={{ p: { xs: 2, sm: 2.5 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', gap: 1, alignItems: 'flex-start' }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography id={headingId} variant="h6" component="h2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
            {metric.name}
          </Typography>
          <Typography variant="caption" color="text.secondary">
            {metricScope(metric)}
          </Typography>
        </Box>
        <ReviewStatusChip reviewStatus={metric.reviewStatus} checkStatus={metric.checkStatus} />
        <IconButton aria-label="Close" onClick={onClose} sx={{ width: 44, height: 44, mt: -1, mr: -1 }}>
          <CloseIcon />
        </IconButton>
      </Box>
      {proposalSlot}

      <PanelField label={<>Expression (Ossie <code>expression</code>)</>}>
        {metric.summary.expression ? <CodeText block>{metric.summary.expression}</CodeText> : <Typography variant="body2" color="text.secondary">No expression</Typography>}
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
            {metric.checkStatus === 'not_checked' ? 'Not checked yet. The checks run when the model is generated.' : 'No check details were recorded.'}
          </Typography>
        ) : (
          <Box component="ul" aria-label="Checks" sx={{ listStyle: 'none', p: 0, m: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
            {checks.map((c) => (
              <Box component="li" key={c.id} sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 1.5 }}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2">{c.label}</Typography>
                  {c.status !== 'passed' && c.reasonCode && (
                    <Typography variant="caption" component="p" color="text.secondary" sx={{ lineHeight: 1.4 }}>
                      {reasonSentence(c.reasonCode, metricReasonParams(metric))}
                    </Typography>
                  )}
                </Box>
                <CheckOutcome status={c.status} />
              </Box>
            ))}
          </Box>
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

      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, '& .MuiButton-root': { minHeight: 44 } }}>
        {canWrite && metric.reviewStatus !== 'accepted' && (
          <Button variant="contained" onClick={onAccept} disabled={busy}>
            Accept
          </Button>
        )}
        {canWrite && metric.reviewStatus !== 'rejected' && (
          <Button variant="outlined" color="error" onClick={onReject} disabled={busy}>
            Reject
          </Button>
        )}
        {canWrite && onReopen && <ReopenButton reviewStatus={metric.reviewStatus} onClick={onReopen} disabled={busy} />}
        {canWrite && (
          <Tooltip title={notInModel ? 'A rejected metric is not in the model. Accept it before editing.' : ''}>
            <span>
              <Button variant="outlined" onClick={onEdit} disabled={busy || notInModel}>
                Edit
              </Button>
            </span>
          </Tooltip>
        )}
        <Tooltip title={notInModel ? 'A rejected metric is not in the model YAML. Accept it to see it there.' : ''}>
          <span>
            <Button variant="outlined" onClick={onViewYaml} disabled={notInModel}>
              View YAML
            </Button>
          </span>
        </Tooltip>
      </Box>
    </Stack>
  );
}
