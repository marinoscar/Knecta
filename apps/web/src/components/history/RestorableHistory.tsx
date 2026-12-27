// The History tab of a model or an ontology (#1175): the list of versions with
// what can be done from it, and what the last restore did.
import { Box } from '@mui/material';

import type { HistorySubject } from '../../services/changeHistory';
import { HistoryList } from './HistoryList';
import type { HistoryPaths } from './historyPaths';
import { RestoreVersionButton } from './RestoreButtons';
import { useRestore } from './useRestore';
import { CompareVersionsLink, ViewVersionLink } from './VersionLinks';

export interface RestorableHistoryProps {
  subject: HistorySubject;
  paths: HistoryPaths;
  /** The version now: when it changes, the list is read again. */
  currentVersion: number;
  canWrite: boolean;
  /** `ontologies:write`. */
  canWriteOntologies: boolean;
  /** The page reads what else it shows, and passes the new `currentVersion`. */
  onRestored: (version: number) => void;
}

export function RestorableHistory({ subject, paths, currentVersion, onRestored, ...permissions }: RestorableHistoryProps) {
  const restore = useRestore({ subject, paths, onRestored, ...permissions });
  return (
    <>
      {restore.notice}
      <HistoryList
        subject={subject}
        currentVersion={currentVersion}
        tools={<CompareVersionsLink paths={paths} />}
        renderAction={(v) => (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            <ViewVersionLink paths={paths} version={v.version} />
            <RestoreVersionButton version={v} currentVersion={currentVersion} restore={restore} />
          </Box>
        )}
      />
      {restore.dialog}
    </>
  );
}
