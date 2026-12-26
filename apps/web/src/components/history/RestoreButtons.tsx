// Where a restore starts (#1175). Each opens a preview; none restores by
// itself. They show nothing where there is nothing to bring back, or without
// write permission.
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import RestoreIcon from '@mui/icons-material/SettingsBackupRestore';
import { Button, Menu, MenuItem } from '@mui/material';
import { useId, useState } from 'react';

import type { HistoryElement, HistoryTimeline, HistoryTimelineEntry, HistoryVersion, HistoryVersionDetail } from '../../services/changeHistory';
import { canRestoreEntry, restoreChoices, restoredThing, type RestoreChoice } from './restoreText';
import type { Restore } from './useRestore';

/** On the page of one version: "Restore this metric", as it was before or after the change shown. */
export function RestoreElementButton({ element, version, restore }: { element: HistoryElement; version: HistoryVersionDetail; restore: Restore }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const menuId = useId();
  const choices = restore.canRestore ? restoreChoices(element, version) : [];
  if (choices.length === 0) return null;

  const { lineageId, kind, key, previousKey } = element;
  const open = ({ version: from, side }: RestoreChoice) => {
    setAnchor(null);
    restore.openElement({
      lineageId,
      kind,
      key: side === 'before' ? (previousKey ?? key) : key,
      version: from,
      ...(side === 'after' ? { from: version } : {}),
      ...(version.current ? { seen: version.version } : {}),
    });
  };
  const what = `Restore ${restoredThing(kind)}`;
  if (choices.length === 1) {
    return (
      <Button variant="contained" startIcon={<RestoreIcon />} onClick={() => open(choices[0])} sx={{ minHeight: 44 }}>
        {what} from version {choices[0].version}
      </Button>
    );
  }
  return (
    <>
      <Button
        variant="contained"
        startIcon={<RestoreIcon />}
        endIcon={<ArrowDropDownIcon />}
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-controls={anchor ? menuId : undefined}
        sx={{ minHeight: 44 }}
      >
        {what}
      </Button>
      <Menu id={menuId} anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {choices.map((choice) => (
          <MenuItem key={choice.version} onClick={() => open(choice)} sx={{ minHeight: 44 }}>
            As in version {choice.version}, {choice.side} this change
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

/** In the history of one element: "Restore this one". */
export function RestoreEntryButton({ entry, timeline, restore }: { entry: HistoryTimelineEntry; timeline: HistoryTimeline; restore: Restore }) {
  if (!restore.canRestore || !canRestoreEntry(entry, timeline)) return null;
  const { lineageId, kind, currentVersion } = timeline;
  return (
    <Button size="small" onClick={() => restore.openElement({ lineageId, kind, key: entry.key, version: entry.version, from: entry, seen: currentVersion })} aria-label={`Restore this one, version ${entry.version}`}>
      Restore this one
    </Button>
  );
}

/** On a row of the list: the version kept before an import. */
export function RestoreVersionButton({ version, currentVersion, restore }: { version: HistoryVersion; currentVersion?: number; restore: Restore }) {
  if (!restore.canRestore || version.current || !version.marks.includes('before_import')) return null;
  return (
    <Button
      variant="outlined"
      size="small"
      onClick={() => restore.openWhole({ version: version.version, from: version, seen: currentVersion })}
      aria-label={`Restore version ${version.version}`}
      sx={{ minHeight: { xs: 44, md: 32 } }}
    >
      Restore
    </Button>
  );
}
