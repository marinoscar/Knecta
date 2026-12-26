// The Export menu of AI usage: what the file holds, then the format, which
// starts the download. Built like `DiagnosticsDownloadMenu`.
import CheckIcon from '@mui/icons-material/Check';
import { Divider, ListItemIcon, ListItemText, ListSubheader, Menu, MenuItem } from '@mui/material';
import { useEffect, useState } from 'react';
import type { UsageExportDetail, UsageExportFormat } from '../../types/aiUsage';

const DETAILS: Array<{ detail: UsageExportDetail; label: string; hint: string }> = [
  { detail: 'daily', label: 'Daily totals per person', hint: 'One row per person and day' },
  { detail: 'daily_feature_model', label: 'Daily totals with feature and model', hint: 'Adds the feature, the provider and the model' },
  { detail: 'calls', label: 'Every model call', hint: 'One row per call, with its time' },
];
const FORMATS: Array<{ format: UsageExportFormat; label: string }> = [
  { format: 'csv', label: 'CSV' },
  { format: 'json', label: 'JSON' },
];

export interface UsageExportMenuProps {
  id?: string;
  anchorEl: HTMLElement | null;
  open: boolean;
  onClose: () => void;
  /** Called with the choice; the menu closes first. */
  onDownload: (detail: UsageExportDetail, format: UsageExportFormat) => void;
}

export function UsageExportMenu({ id, anchorEl, open, onClose, onDownload }: UsageExportMenuProps) {
  const [detail, setDetail] = useState<UsageExportDetail>('daily');
  useEffect(() => {
    if (open) setDetail('daily');
  }, [open]);

  return (
    <Menu
      id={id}
      anchorEl={anchorEl}
      open={open}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      PaperProps={{ sx: { width: 340, maxWidth: 'calc(100vw - 32px)' } }}
    >
      <ListSubheader component="div" sx={{ lineHeight: '32px', bgcolor: 'transparent' }}>
        Contents
      </ListSubheader>
      {DETAILS.map((choice) => (
        <MenuItem
          key={choice.detail}
          role="menuitemradio"
          aria-checked={detail === choice.detail}
          selected={detail === choice.detail}
          onClick={() => setDetail(choice.detail)}
          sx={{ minHeight: 44, whiteSpace: 'normal' }}
        >
          <ListItemIcon>{detail === choice.detail && <CheckIcon fontSize="small" />}</ListItemIcon>
          <ListItemText primary={choice.label} secondary={choice.hint} />
        </MenuItem>
      ))}
      <Divider />
      <ListSubheader component="div" sx={{ lineHeight: '32px', bgcolor: 'transparent' }}>
        Download as
      </ListSubheader>
      {FORMATS.map(({ format, label }) => (
        <MenuItem
          key={format}
          onClick={() => {
            onClose();
            onDownload(detail, format);
          }}
          sx={{ minHeight: 44 }}
        >
          <ListItemText inset primary={label} />
        </MenuItem>
      ))}
      <Divider />
      <ListSubheader component="div" sx={{ lineHeight: 1.5, py: 1, bgcolor: 'transparent', typography: 'caption', color: 'text.secondary' }}>
        Token counts only. No prompts or answers.
      </ListSubheader>
    </Menu>
  );
}
