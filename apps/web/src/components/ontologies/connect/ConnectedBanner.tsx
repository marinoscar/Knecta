/** After concepts were connected to data (BF.10): what has data now, what has not, and the version it made. */
import { Alert, AlertTitle, Link } from '@mui/material';
import { Link as RouterLink } from 'react-router-dom';

import { businessHistoryPaths } from '../../history/historyPaths';
import type { ConnectedResult } from './connectModel';
import { connectedText } from './connectText';

/** What the matching screen hands over in the state of the address. */
export function connectedResultOf(state: unknown): ConnectedResult | null {
  const result = (state as { connectedData?: ConnectedResult } | null)?.connectedData;
  return typeof result?.version === 'number' && Array.isArray(result.without) ? result : null;
}

export function ConnectedBanner({ ontologyId, result, onClose }: { ontologyId: string; result: ConnectedResult; onClose: () => void }) {
  const { title, body } = connectedText(result);
  return (
    <Alert severity="success" role="status" onClose={onClose} sx={{ mb: 2, flex: 'none', overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0 } }}>
      <AlertTitle sx={{ fontWeight: 600 }}>{title}</AlertTitle>
      {body}{' '}
      <Link component={RouterLink} to={businessHistoryPaths(ontologyId).version(result.version)} color="inherit" sx={{ display: 'inline-block', py: { xs: 1.5, sm: 0 } }}>
        See the change in the history
      </Link>
    </Alert>
  );
}
