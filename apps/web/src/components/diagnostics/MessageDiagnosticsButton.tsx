// "Download diagnostics" of one answer, for the chat's owner (DIAG.6, #520):
// in the header of the Insights panel.
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { Button } from '@mui/material';
import { useState } from 'react';
import { downloadMessageDiagnostics } from '../../services/diagnostics';
import { DiagnosticsDownloadMenu } from './DiagnosticsDownloadMenu';
import { useDiagnosticsDownload } from './useDiagnosticsDownload';

const MENU_ID = 'message-diagnostics-menu';
const FORMATS = ['json', 'md'] as const;

export interface MessageDiagnosticsButtonProps {
  chatId: string;
  messageId: string;
}

export function MessageDiagnosticsButton({ chatId, messageId }: MessageDiagnosticsButtonProps) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const { run, busy, feedback } = useDiagnosticsDownload();

  return (
    <>
      <Button
        size="small"
        color="inherit"
        startIcon={<FileDownloadOutlinedIcon fontSize="small" />}
        endIcon={<ArrowDropDownIcon />}
        aria-haspopup="menu"
        aria-controls={anchor ? MENU_ID : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
        disabled={busy}
        data-testid="download-diagnostics"
        sx={{ minHeight: 44, flexShrink: 0, whiteSpace: 'nowrap' }}
      >
        Download diagnostics
      </Button>
      <DiagnosticsDownloadMenu
        id={MENU_ID}
        anchorEl={anchor}
        open={Boolean(anchor)}
        onClose={() => setAnchor(null)}
        formats={FORMATS}
        onDownload={(format, level) => void run(() => downloadMessageDiagnostics(chatId, messageId, format, level))}
      />
      {feedback}
    </>
  );
}
