import { Alert, AlertTitle, Button, Typography } from '@mui/material';
import { EditOutlined as EditIcon, FactCheckOutlined as CheckIcon } from '@mui/icons-material';
import { Link as RouterLink } from 'react-router-dom';
import type { DataChatMessage } from '../../types';
import { LINK_NOT_CHECKED_HELP, datasetQueryFixPath, datasetQueryRefusalText, relationshipCheckPath, sourceRefusalOf } from './answerSources';
import { useConnectionName } from './ConnectionNames';

interface SourceRefusalNoteProps {
  metadata: DataChatMessage['metadata'];
  /** The chat's semantic model, given only to someone who may check its relationships (needs a router). */
  checkModelId?: string;
}

/** The way out of a relationship that nothing confirms: its check in the semantic model, or who can do it. */
export function LinkNotCheckedHelp({ metadata, checkModelId }: SourceRefusalNoteProps) {
  if (!checkModelId) {
    return (
      <Typography variant="body2" sx={{ mt: 0.5 }}>
        {LINK_NOT_CHECKED_HELP}
      </Typography>
    );
  }
  return (
    <Button
      component={RouterLink}
      to={relationshipCheckPath(checkModelId, metadata)}
      onClick={(e: React.MouseEvent) => e.stopPropagation()}
      size="small"
      variant="outlined"
      color="inherit"
      startIcon={<CheckIcon />}
      sx={{ mt: 1, minHeight: 44 }}
    >
      Check the relationship
    </Button>
  );
}

/**
 * Why data of several connections could not be brought together (#649), under
 * the answer's own sentence: a heading, the connections and, for a relationship
 * that nothing confirms, where to check it. A query dataset that cannot be read
 * (#674) is named, never its query, with the way to it for someone who may edit
 * the model. Nothing for any other refusal.
 */
export function SourceRefusalNote({ metadata, checkModelId }: SourceRefusalNoteProps) {
  const nameOf = useConnectionName();
  const refusal = sourceRefusalOf(metadata?.cannotAnswer?.reason);
  if (!refusal) return null;
  const keys = metadata?.cannotAnswer?.sourceKeys ?? [];
  const queryRefusal = datasetQueryRefusalText(metadata?.cannotAnswer);
  return (
    <Alert severity="info" variant="outlined" data-testid="source-refusal" sx={{ mt: 1.5, '& .MuiAlert-message': { minWidth: 0, overflowWrap: 'anywhere' } }}>
      <AlertTitle sx={{ mb: 0.25, typography: 'subtitle2' }}>{refusal.title}</AlertTitle>
      {keys.length > 0 && <Typography variant="body2">Connections: {keys.map(nameOf).join(', ')}</Typography>}
      {refusal.code === 'connection_link_not_checked' && <LinkNotCheckedHelp metadata={metadata} checkModelId={checkModelId} />}
      {queryRefusal && (
        <Typography variant="body2" data-testid="dataset-query-refusal">
          {queryRefusal}
        </Typography>
      )}
      {queryRefusal && checkModelId && (
        <Button
          component={RouterLink}
          to={datasetQueryFixPath(checkModelId, metadata?.cannotAnswer?.missingDatasets)}
          onClick={(e: React.MouseEvent) => e.stopPropagation()}
          size="small"
          variant="outlined"
          color="inherit"
          startIcon={<EditIcon />}
          sx={{ mt: 1, minHeight: 44 }}
        >
          Open the dataset
        </Button>
      )}
    </Alert>
  );
}
