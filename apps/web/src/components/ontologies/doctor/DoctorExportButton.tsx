import { useId, useState } from 'react';
import { Button, ListItemText, Menu, MenuItem } from '@mui/material';
import { FileDownloadOutlined as ExportIcon } from '@mui/icons-material';
import type { DoctorRunSummary } from '../../../services/ontologyDoctor';
import type { DoctorExportFormat } from '../../../services/ontologyDoctorExport';
import { useDoctorExport, type DoctorNotify } from './useDoctorExport';

const FORMATS: { format: DoctorExportFormat; label: string; hint: string }[] = [
  { format: 'json', label: 'JSON', hint: 'For AI agents and pipelines' },
  { format: 'md', label: 'Markdown', hint: 'For people and tickets' },
];

export interface DoctorExportButtonProps {
  ontologyId: string;
  run: Pick<DoctorRunSummary, 'id' | 'status'>;
  onNotify: DoctorNotify;
}

/** "Export report" of the check-up on the screen, as JSON or Markdown. Only a completed one has a report. */
export function DoctorExportButton({ ontologyId, run, onNotify }: DoctorExportButtonProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { busy, download } = useDoctorExport(ontologyId, run.id, onNotify);
  const menuId = useId();
  if (run.status !== 'completed') return null;
  return (
    <>
      <Button
        variant="outlined"
        startIcon={<ExportIcon />}
        disabled={busy}
        onClick={(e) => setAnchor(e.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        aria-controls={anchor ? menuId : undefined}
        sx={{ minHeight: 44, whiteSpace: 'nowrap', mr: 'auto' }}
      >
        {busy ? 'Exporting…' : 'Export report'}
      </Button>
      <Menu id={menuId} anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        {FORMATS.map(({ format, label, hint }) => (
          <MenuItem
            key={format}
            onClick={() => {
              setAnchor(null);
              void download(format);
            }}
            sx={{ minHeight: 44 }}
          >
            <ListItemText primary={label} secondary={hint} />
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
