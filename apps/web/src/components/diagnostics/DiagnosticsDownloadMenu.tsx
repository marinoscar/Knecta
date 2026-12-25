// The menu of a diagnostics download (DIAG.6, #520): what the file holds
// ("Safe to share", the default, or "Full"), then the format, which starts the
// download. One menu for an answer, a chat, an administrator's row and an export.
import CheckIcon from '@mui/icons-material/Check';
import { Alert, Divider, ListItemIcon, ListItemText, ListSubheader, Menu, MenuItem } from '@mui/material';
import { useEffect, useState } from 'react';
import type { DiagnosticsFormat, DiagnosticsLevel } from '../../types/diagnostics';
import { FORMAT_LABELS } from './signals';

/** The one-line warning of the "Full" level. */
export const FULL_LEVEL_WARNING = 'A full file can hold data values. Share it only with people who may see the data.';

/** What a diagnostics file can hold. */
export const LEVELS: Array<{ level: DiagnosticsLevel; label: string; hint: string }> = [
  { level: 'shareable', label: 'Safe to share', hint: 'Data values removed' },
  { level: 'full', label: 'Full', hint: 'The stored record, unchanged' },
];

export interface DiagnosticsDownloadMenuProps<F extends DiagnosticsFormat> {
  id?: string;
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  /** The formats offered, in order. */
  formats: readonly F[];
  /** Called with the choice; the menu closes first. */
  onDownload: (format: F, level: DiagnosticsLevel) => void;
}

export function DiagnosticsDownloadMenu<F extends DiagnosticsFormat>({
  id,
  anchorEl,
  open,
  onClose,
  formats,
  onDownload,
}: DiagnosticsDownloadMenuProps<F>) {
  const [level, setLevel] = useState<DiagnosticsLevel>('shareable');
  // Every opening starts at the safe level: "Full" is chosen on purpose each time.
  useEffect(() => {
    if (open) setLevel('shareable');
  }, [open]);

  return (
    <Menu
      id={id}
      anchorEl={anchorEl}
      open={open}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      PaperProps={{ sx: { width: 300, maxWidth: "calc(100vw - 32px)" } }}
    >
      <ListSubheader component="div" sx={{ lineHeight: '32px', bgcolor: 'transparent' }}>
        Contents
      </ListSubheader>
      {LEVELS.map((choice) => (
        <MenuItem
          key={choice.level}
          role="menuitemradio"
          aria-checked={level === choice.level}
          onClick={() => setLevel(choice.level)}
          sx={{ minHeight: 44 }}
        >
          <ListItemIcon>{level === choice.level && <CheckIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary={choice.label} secondary={choice.hint} />
        </MenuItem>
      ))}
      {level === 'full' && (
        <Alert severity="warning" sx={{ mx: 1, my: 0.5, whiteSpace: 'normal' }} data-testid="diagnostics-full-warning">
          {FULL_LEVEL_WARNING}
        </Alert>
      )}
      <Divider />
      <ListSubheader component="div" sx={{ lineHeight: '32px', bgcolor: 'transparent' }}>
        Download as
      </ListSubheader>
      {formats.map((format) => (
        <MenuItem
          key={format}
          onClick={() => {
            onClose();
            onDownload(format, level);
          }}
          sx={{ minHeight: 44 }}
        >
          <ListItemText inset primary={FORMAT_LABELS[format]} />
        </MenuItem>
      ))}
    </Menu>
  );
}
