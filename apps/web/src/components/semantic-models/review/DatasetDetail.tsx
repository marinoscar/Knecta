/**
 * The detail card of one dataset (SMQ.12, mock 2): display name,
 * description, source, primary key, unique keys (with "Proven unique" when a
 * declared constraint says so, "Unique in sampled rows" when only the sample
 * does), synonyms and instructions for AI. Edit opens a form; "Regenerate
 * this dataset" waits for SMQ.16. A table the last run could not generate
 * shows its reason instead.
 */
import { Box, Button, Chip, Paper, Tooltip, Typography } from '@mui/material';
import { Edit as EditIcon, Refresh as RegenerateIcon, VerifiedOutlined as ProvenIcon } from '@mui/icons-material';
import type { ModelElement } from '../../../services/semanticModelElements';
import { CodeText, PanelField, ReviewStatusChip } from './ReviewParts';
import { reasonSentence } from './reasonSentences';
import { datasetView, findDataset, uniqueKeyBasis } from './datasetDocument';

export interface FailedTable {
  table: string;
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
  canWrite: boolean;
  onEdit: () => void;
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

function RegenerateButton() {
  return (
    <Tooltip title="Regenerating one dataset comes in a later release">
      <span>
        <Button variant="outlined" startIcon={<RegenerateIcon aria-hidden />} disabled sx={{ minHeight: 44 }}>
          Regenerate this dataset
        </Button>
      </span>
    </Tooltip>
  );
}

export function DatasetDetail({ datasetKey, document, element, failed, canWrite, onEdit }: DatasetDetailProps) {
  const fragment = findDataset(document, datasetKey);
  const view = datasetView(fragment, datasetKey);

  if (!fragment) {
    return (
      <Paper variant="outlined" component="section" aria-labelledby="dataset-detail-title" sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5, alignItems: 'flex-start', justifyContent: 'space-between', mb: 1.5 }}>
          <Typography id="dataset-detail-title" variant="h6" component="h2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>
            {failed ? failed.table : datasetKey}
          </Typography>
          {canWrite && failed && <RegenerateButton />}
        </Box>
        <Typography variant="body2" color="text.secondary">
          {failed
            ? `The last generation run could not build this table. ${reasonSentence(failed.reasonCode) ?? ''}`
            : element && !element.inModel
              ? 'This dataset was rejected, so it is not in the model. Its fields left with it.'
              : 'This dataset is not in the model.'}
        </Typography>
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
          {element && <ReviewStatusChip reviewStatus={element.reviewStatus} checkStatus={element.checkStatus} />}
          {canWrite && (
            <Button variant="outlined" startIcon={<EditIcon aria-hidden />} onClick={onEdit} sx={{ minHeight: 44 }}>
              Edit
            </Button>
          )}
          {canWrite && <RegenerateButton />}
        </Box>
      </Box>

      {failed && (
        <Typography variant="body2" color="error.main" sx={{ mb: 1.5 }}>
          The last generation run could not rebuild this table. {reasonSentence(failed.reasonCode)}
        </Typography>
      )}

      <Typography variant="body1" color={view.description ? 'text.primary' : 'text.secondary'} sx={{ mb: 2, overflowWrap: 'anywhere' }}>
        {view.description || 'No description'}
      </Typography>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, minmax(0, 1fr))' }, gap: 2, mb: 2 }}>
        <PanelField label="Source">
          {view.source ? <CodeText>{view.source}</CodeText> : <Typography variant="body2" color="text.secondary">Not recorded</Typography>}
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
    </Paper>
  );
}
