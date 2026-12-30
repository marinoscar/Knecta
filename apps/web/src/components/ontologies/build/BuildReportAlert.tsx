import { Alert, Button, Stack } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import type { OntologyBuild } from '../../../types';
import { conceptGapsText, disabledQueriesText, heldBackText, rebuildReport, uncheckedQueriesText } from './buildText';

/** What a rebuild, or a retry of it, left for a person to look at: verified queries it disabled or could not check, concepts that lost their table or field, relationships it holds back. */
export function BuildReportAlert({ build, semanticModelId, onClose }: { build: OntologyBuild; semanticModelId?: string | null; onClose: () => void }) {
  const report = rebuildReport(build);
  if (!report) return null;
  const { disabledQueries, uncheckedQueries, conceptGaps, heldBack } = report;
  return (
    <Alert severity="warning" onClose={onClose} sx={{ flex: 'none', mb: 2, overflowWrap: 'anywhere', '& .MuiAlert-action .MuiIconButton-root': { width: 44, height: 44, mt: -0.75 } }}>
      The build is done, but check this. {disabledQueries > 0 && disabledQueriesText(disabledQueries)} {uncheckedQueries > 0 && uncheckedQueriesText(uncheckedQueries)}{' '}
      {conceptGaps.length > 0 && conceptGapsText(conceptGaps)} {heldBack > 0 && heldBackText(heldBack)}
      <Stack direction="row" spacing={1} useFlexGap sx={{ mt: 0.5, ml: -1, flexWrap: 'wrap', '& .MuiButton-root': { minHeight: 44 } }}>
        {disabledQueries + uncheckedQueries > 0 && (
          <Button component={RouterLink} to="?section=verified" color="inherit">
            Open verified queries
          </Button>
        )}
        {conceptGaps.length > 0 && (
          <Button component={RouterLink} to="?section=glossary" color="inherit">
            Open the glossary
          </Button>
        )}
        {heldBack > 0 && semanticModelId && (
          <Button component={RouterLink} to={`/semantic-models/${semanticModelId}/relationships?check=inconclusive`} color="inherit">
            Open relationships
          </Button>
        )}
      </Stack>
    </Alert>
  );
}
