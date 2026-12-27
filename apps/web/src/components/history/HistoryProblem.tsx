// Why a page of the history shows nothing (#1174).
import { History as HistoryIcon } from '@mui/icons-material';
import { Alert, AlertTitle } from '@mui/material';

import { HISTORY_ELEMENT_NOT_FOUND, HISTORY_UNREADABLE, HISTORY_VERSION_NOT_FOUND, hasErrorCode } from '../../services/errorCodes';
import { EmptyState, ErrorBanner } from '../../ui';

export interface HistoryProblemProps {
  error: unknown;
  /** The list of versions. */
  listPath: string;
  onRetry: () => void;
}

/** The version an error is about, when it says so. */
function versionOf(error: unknown): number | null {
  const details = (error as { details?: { version?: unknown } } | null)?.details;
  return typeof details?.version === 'number' ? details.version : null;
}

export function HistoryProblem({ error, listPath, onRetry }: HistoryProblemProps) {
  const toList = { key: 'list', label: 'Open the history', to: listPath };
  const version = versionOf(error);
  const name = version === null ? 'This version' : `Version ${version}`;
  if (hasErrorCode(error, HISTORY_VERSION_NOT_FOUND)) {
    return <EmptyState Icon={HistoryIcon} title={`${name} is not in the history`} body="It was never recorded, or it was deleted because of its age." action={toList} />;
  }
  if (hasErrorCode(error, HISTORY_ELEMENT_NOT_FOUND)) {
    return <EmptyState Icon={HistoryIcon} title="This element is not in the history" body="No recorded version names it. The versions that did can have been deleted because of their age." action={toList} />;
  }
  if (hasErrorCode(error, HISTORY_UNREADABLE)) {
    return (
      <Alert severity="warning">
        <AlertTitle>{name} cannot be read back exactly</AlertTitle>
        What is stored does not match what was recorded, so it is not shown here. What you use now is not affected.
      </Alert>
    );
  }
  return <ErrorBanner error={error instanceof Error && error.message ? error.message : 'Failed to load the history'} onRetry={onRetry} />;
}
