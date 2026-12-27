/** After concepts were connected to data (BF.10): what has data now, what has not, and the version it made. */
import { useEffect, useId, useRef } from 'react';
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

/** Takes the focus when it appears, which reads it, so it is no live region: the button that connected them is on the page before. */
export function ConnectedBanner({ ontologyId, result, onClose }: { ontologyId: string; result: ConnectedResult; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const titleId = useId();
  const { title, body } = connectedText(result);
  return (
    <Alert ref={ref} tabIndex={-1} severity="success" role="region" aria-labelledby={titleId} onClose={onClose} sx={{ mb: 2, outline: 'none', flex: 'none', overflowWrap: 'anywhere', '& .MuiAlert-message': { minWidth: 0 } }}>
      <AlertTitle id={titleId} sx={{ fontWeight: 600 }}>{title}</AlertTitle>
      {body}{' '}
      <Link component={RouterLink} to={businessHistoryPaths(ontologyId).version(result.version)} color="inherit" sx={{ display: 'inline-block', py: { xs: 1.5, sm: 0 } }}>
        See the change in the history
      </Link>
    </Alert>
  );
}
