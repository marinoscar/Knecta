/**
 * The detail card of one dataset (SMQ.12, mock 2): display name,
 * description, source, primary key, unique keys (with "Proven unique" when a
 * declared constraint says so, "Checked on all rows" when a check over the
 * whole table says so, "Unique in sampled rows" when only the sample
 * does), synonyms and instructions for AI. Edit opens a form; "Regenerate
 * this dataset" (SMQ.16) asks for confirmation and starts a regeneration
 * run. A table no run could generate shows its reason and "Retry this table".
 * An accepted or rejected dataset offers "Reopen" (SMS.7) to writers.
 */
import type { ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import { Box, Button, Chip, Paper, Typography } from '@mui/material';
import { DoneAll as AcceptAllIcon, Edit as EditIcon, Refresh as RegenerateIcon, Replay as RetryIcon, VerifiedOutlined as ProvenIcon } from '@mui/icons-material';
import { ElementHistoryLink } from '../../history/ElementHistoryLink';
import { useCanOpenLlmProviders } from '../../../hooks/useCanOpenLlmProviders';
import type { ModelElement } from '../../../services/semanticModelElements';
import { CodeText, PanelField, ReopenButton, ReviewStatusChip } from './ReviewParts';
import { WarehouseAction } from '../../access/WarehouseAccess';
import { ProviderPageLink } from '../runs/ProviderPageLink';
import { queryReasonSentence, reasonSentence } from './reasonSentences';
import { WhereFrom } from './WhereFrom';
import { datasetView, domainsTabPath, findDataset, uniqueKeyBasis } from './datasetDocument';
import { QueryChip, ReadsChips } from '../authoring/dataset/query/QueryParts';
import { isQueryDataset, tablesNamedIn, uncheckedSince } from '../authoring/dataset/query/queryDataset';
import { queryDatasetOf } from '../queryEntries';

export interface FailedTable {
  table: string;
  sourceKey?: string;
  database?: string;
  reasonCode: string;
  message: string;
}

export interface DatasetDetailProps {
  datasetKey: string;
  document: Record<string, unknown> | null;
  /** The dataset's review row; null while it loads. */
  element: ModelElement | null;
  /** Set when the last run could not generate this table. */
  failed?: FailedTable | null;
  /** #647: the connection it is on, for a model with several. */
  connection?: string | null;
  canWrite: boolean;
  onEdit: () => void;
  /** SMQ.16: `semantic_models:generate`, for "Regenerate this dataset" and "Retry this table". */
  canGenerate?: boolean;
  onRegenerate?: () => void;
  onRetry?: () => void;
  /** SMQ.16: the "New version available" notice of the dataset, when one waits. */
  proposalSlot?: ReactNode;
  /** SMQ.21: with it, the domain chip links to the Domains tab of this model (where the domain is changed). */
  modelId?: string;
  /** #466: "Accept all in this dataset (N)"; N is the dataset and its fields still waiting for review. */
  onAcceptAll?: () => void;
  acceptAllCount?: number | null;
  /** SMS.7: back to "needs review" (a rejected dataset returns to the model); shown for an accepted or rejected dataset. */
  onReopen?: () => void;
  /** The reopen request is in flight. */
  reopening?: boolean;
  /** The error of the last reopen, with Reload for a stale version. */
  errorSlot?: ReactNode;
}

function Keys({ columns }: { columns: string[] }) {
  return columns.length === 0 ? (
    <Typography variant="body2" color="text.secondary">
      None
    </Typography>
  ) : (
    <CodeText>{columns.join(', ')}</CodeText>
  );
}

function Connection({ name }: { name: string }) {
  return (
    <PanelField label="Connection">
      <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
        {name}
      </Typography>
    </PanelField>
  );
}

function RegenerateButton({ onClick }: { onClick: () => void }) {
  return (
    <WarehouseAction>
      <Button variant="outlined" startIcon={<RegenerateIcon aria-hidden />} onClick={onClick} sx={{ minHeight: 44 }}>
        Regenerate this dataset
      </Button>
    </WarehouseAction>
  );
}

function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <WarehouseAction>
      <Button variant="contained" startIcon={<RetryIcon aria-hidden />} onClick={onClick} sx={{ minHeight: 44 }}>
        Retry this table
      </Button>
    </WarehouseAction>
  );
}

export function DatasetDetail({
  datasetKey,
  document,
  element,
  failed,
  connection,
  canWrite,
  onEdit,
  canGenerate = false,
  onRegenerate,
  onRetry,
  proposalSlot,
  onAcceptAll,
  acceptAllCount,
  onReopen,
  reopening = false,
  errorSlot,
  modelId,
}: DatasetDetailProps) {
  const canOpenProviders = useCanOpenLlmProviders();
  const fragment = findDataset(document, datasetKey);
  const view = datasetView(fragment, datasetKey);
  /** The source is a query (#672): shown as the tables it reads, not as a long text. */
  const ofQuery = isQueryDataset(fragment);
  const unchecked = ofQuery ? uncheckedSince(element) : null;
  const reads = ofQuery ? tablesNamedIn(view.source) : [];
  const reopen = canWrite && element && onReopen ? <ReopenButton reviewStatus={element.reviewStatus} onClick={onReopen} disabled={reopening} /> : null;
  // A failed table can have the row of another dataset selected
  const own = modelId && element?.key === datasetKey ? { modelId, element } : null;
  const history = own && <ElementHistoryLink {...own} />;
  const whereFrom = own?.element.provenance?.length ? (
    <Box sx={{ mt: 2 }}>
      <WhereFrom {...own} />
    </Box>
  ) : null;
  const edit = (
    <Button variant="outlined" startIcon={<EditIcon aria-hidden />} onClick={onEdit} sx={{ minHeight: 44 }}>
      Edit
    </Button>
  );

  if (!fragment) {
    // Listed as part of the model but not in the loaded document: the document is an old one, and Edit says so
    const unloaded = !failed && element?.key === datasetKey && element.inModel;
    return (
      <Paper variant="outlined" component="section" aria-labelledby="dataset-detail-title" sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'flex-start', justifyContent: 'space-between', mb: 1.5 }}>
          <Typography id="dataset-detail-title" variant="h6" component="h2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
            {failed ? (queryDatasetOf(failed) ?? failed.table) : datasetKey}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            {element && !failed && <ReviewStatusChip reviewStatus={element.reviewStatus} checkStatus={element.checkStatus} />}
            {canWrite && unloaded && edit}
            {!failed && reopen}
            {history}
            {canGenerate && failed && onRetry && <RetryButton onClick={onRetry} />}
          </Box>
        </Box>
        {errorSlot && <Box sx={{ mb: 1.5 }}>{errorSlot}</Box>}
        <Typography variant="body2" color="text.secondary">
          {failed ? (
            <ProviderPageLink
              text={
                queryDatasetOf(failed) !== null
                  ? `A generation run could not describe this dataset from its query. ${queryReasonSentence(failed.reasonCode, { canOpenProviders }) ?? ''}`
                  : `A generation run could not build this table. ${reasonSentence(failed.reasonCode, { canOpenProviders }) ?? ''}`
              }
            />
          ) : element && !element.inModel ? (
            `This dataset was rejected, so it is not in the model. Its fields left with it.${canWrite && onReopen ? ' Reopen it to put it back.' : ''}`
          ) : (
            'This dataset is not in the model.'
          )}
        </Typography>
        {connection && (
          <Box sx={{ mt: 1.5 }}>
            <Connection name={connection} />
          </Box>
        )}
        {whereFrom}
      </Paper>
    );
  }

  return (
    <Paper variant="outlined" component="section" aria-labelledby="dataset-detail-title" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'flex-start', justifyContent: 'space-between', mb: 1.5 }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography id="dataset-detail-title" variant="h6" component="h2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
            {view.name}
          </Typography>
          {view.label && (
            <Typography variant="body2" color="text.secondary">
              {view.label}
            </Typography>
          )}
        </Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
          {view.domain &&
            (modelId ? (
              <Chip
                size="small"
                variant="outlined"
                clickable
                component={RouterLink}
                to={domainsTabPath(modelId, view.domain)}
                label={`Domain: ${view.domain}`}
                title="Open the Domains tab on this domain"
                // A finger needs more than the height of a chip
                sx={{ maxWidth: '100%', position: 'relative', '&::after': { content: '""', position: 'absolute', inset: '-10px 0' } }}
              />
            ) : (
              <Chip size="small" variant="outlined" label={`Domain: ${view.domain}`} sx={{ maxWidth: '100%' }} />
            ))}
          {ofQuery && <QueryChip />}
          {element && <ReviewStatusChip reviewStatus={element.reviewStatus} checkStatus={element.checkStatus} />}
          {canWrite && edit}
          {reopen}
          {history}
          {canGenerate && onRegenerate && view.source && <RegenerateButton onClick={onRegenerate} />}
          {canWrite && onAcceptAll && (
            <Button
              variant="contained"
              startIcon={<AcceptAllIcon aria-hidden />}
              onClick={onAcceptAll}
              disabled={acceptAllCount === 0}
              sx={{ minHeight: 44, width: { xs: '100%', sm: 'auto' } }}
            >
              {acceptAllCount == null ? 'Accept all in this dataset' : `Accept all in this dataset (${acceptAllCount.toLocaleString('en-US')})`}
            </Button>
          )}
        </Box>
      </Box>

      {errorSlot && <Box sx={{ mb: 1.5 }}>{errorSlot}</Box>}
      {proposalSlot && <Box sx={{ mb: 1.5 }}>{proposalSlot}</Box>}

      {unchecked && (
        <Box role="note" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.5, rowGap: 0.5, mb: 1.5 }}>
          <Typography variant="body2">{unchecked}</Typography>
          {canWrite && (
            <Button variant="outlined" size="small" onClick={onEdit} sx={{ minHeight: { xs: 44, sm: 32 } }}>
              Open to check
            </Button>
          )}
        </Box>
      )}

      {failed && (
        <Typography variant="body2" color="error.main" sx={{ mb: 1.5 }}>
          <ProviderPageLink
            text={
              queryDatasetOf(failed) !== null
                ? `The last generation run could not describe this dataset again from its query. ${queryReasonSentence(failed.reasonCode, { canOpenProviders }) ?? ''}`
                : `The last generation run could not rebuild this table. ${reasonSentence(failed.reasonCode, { canOpenProviders }) ?? ''}`
            }
          />
        </Typography>
      )}

      <Typography variant="body1" color={view.description ? 'text.primary' : 'text.secondary'} sx={{ mb: 2, overflowWrap: 'anywhere' }}>
        {view.description || 'No description'}
      </Typography>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 2, mb: 2 }}>
        <PanelField label="Source">
          {ofQuery ? (
            reads.length > 0 ? <ReadsChips tables={reads} label="A query that reads" /> : <Typography variant="body2">A query. Edit shows it.</Typography>
          ) : view.source ? (
            <CodeText>{view.source}</CodeText>
          ) : (
            <Typography variant="body2" color="text.secondary">Not recorded</Typography>
          )}
          {connection && (
            <Box sx={{ mt: 1.5 }}>
              <Connection name={connection} />
            </Box>
          )}
        </PanelField>
        <PanelField label="Primary key">
          <Keys columns={view.primaryKey} />
        </PanelField>
        <PanelField label="Unique keys">
          {view.uniqueKeys.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              None
            </Typography>
          ) : (
            <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              {view.uniqueKeys.map((k) => {
                const basis = uniqueKeyBasis(element?.evidence, k);
                return (
                  <Box component="li" key={k.join(',')} sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, alignItems: 'center' }}>
                    <CodeText>{k.join(', ')}</CodeText>
                    {basis === 'declared' && <Chip size="small" color="success" icon={<ProvenIcon aria-hidden />} label="Proven unique" />}
                    {basis === 'full' && <Chip size="small" color="success" variant="outlined" label="Checked on all rows" />}
                    {basis === 'sample' && <Chip size="small" color="info" variant="outlined" label="Unique in sampled rows" />}
                  </Box>
                );
              })}
            </Box>
          )}
        </PanelField>
      </Box>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
        <PanelField label="Synonyms">
          {view.synonyms.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              None
            </Typography>
          ) : (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5 }}>
              {view.synonyms.map((s) => (
                <Chip key={s} size="small" label={s} variant="outlined" />
              ))}
            </Box>
          )}
        </PanelField>
        <PanelField label="Instructions for AI">
          <Typography variant="body2" color={view.instructions ? 'text.primary' : 'text.secondary'} sx={{ overflowWrap: 'anywhere' }}>
            {view.instructions || 'None'}
          </Typography>
        </PanelField>
      </Box>
      {whereFrom}
    </Paper>
  );
}
