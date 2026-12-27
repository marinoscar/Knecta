// The History tab of a model or an ontology (#1175): the list of versions with
// what can be done from it, and what the last restore did.
import { Box } from '@mui/material';
import type { ReactNode } from 'react';

import type { HistorySubject } from '../../services/changeHistory';
import { HistoryList } from './HistoryList';
import type { HistoryPaths } from './historyPaths';
import { RestoreVersionButton } from './RestoreButtons';
import { useRestore, type Restore } from './useRestore';
import { CompareVersionsLink, ViewVersionLink } from './VersionLinks';

export interface RestorableHistoryProps {
  subject: HistorySubject;
  paths: HistoryPaths;
  /** The version now, where the page knows it. */
  currentVersion?: number;
  /** When it changes, the list is read again too. */
  reloadKey?: number;
  canWrite: boolean;
  /** `ontologies:write`. */
  canWriteOntologies: boolean;
  /** The page reads what else it shows, and passes the new `currentVersion`. */
  onRestored: (version: number) => void;
  /** Where "View" goes; the page of the version by default. */
  viewPath?: (version: number) => string;
  /** The version whose panel is open. */
  selected?: number | null;
  /** The panel of a version, which can restore from it. */
  panel?: (restore: Restore) => ReactNode;
}

export function RestorableHistory({ subject, paths, currentVersion, reloadKey, onRestored, viewPath = paths.version, selected, panel, ...permissions }: RestorableHistoryProps) {
  const restore = useRestore({ subject, paths, onRestored, ...permissions });
  return (
    <>
      {restore.notice}
      <HistoryList
        subject={subject}
        currentVersion={currentVersion}
        reloadKey={reloadKey}
        selected={selected}
        tools={<CompareVersionsLink paths={paths} />}
        renderAction={(v) => (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
            <ViewVersionLink to={viewPath(v.version)} version={v.version} />
            <RestoreVersionButton version={v} currentVersion={currentVersion} restore={restore} />
          </Box>
        )}
      />
      {panel?.(restore)}
      {restore.dialog}
    </>
  );
}
