// The Export action of a usage page: the header button with its menu, the
// download, and what it reports ("Usage exported", a cut file, a refusal).
import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { Alert } from '@mui/material';
import { useState, type ReactNode } from 'react';
import { downloadUsageExport } from '../../services/aiUsage';
import type { UsageExportDetail, UsageExportFormat, UsageFilters } from '../../types/aiUsage';
import type { PageAction } from '../../ui';
import { saveBlob } from '../../utils/saveBlob';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import { UsageExportMenu } from './UsageExportMenu';

/** The most calls one file holds. */
const EXPORT_MAX_CALLS = 100_000;

export interface UsageExport {
  action: PageAction;
  /** The note of a cut file; render it above the panels. */
  note: ReactNode;
  /** The snackbars; render once. */
  feedback: ReactNode;
}

export function useUsageExport(filters: UsageFilters, disabled = false): UsageExport {
  const { succeed, fail, feedback } = useSaveFeedback();
  const [busy, setBusy] = useState(false);
  const [cut, setCut] = useState<string | null>(null);

  const download = async (detail: UsageExportDetail, format: UsageExportFormat) => {
    setBusy(true);
    setCut(null);
    try {
      const file = await downloadUsageExport(filters, detail, format);
      saveBlob(file.blob, file.filename);
      succeed('Usage exported');
      if (file.truncated) {
        const count = (file.count ?? EXPORT_MAX_CALLS).toLocaleString();
        setCut(`The file holds the newest ${count} calls${file.total === null ? '' : ` of ${file.total.toLocaleString()}`}.`);
      }
    } catch (err) {
      fail(err, 'Failed to export the usage');
    } finally {
      setBusy(false);
    }
  };

  return {
    action: {
      key: 'export',
      label: 'Export',
      Icon: FileDownloadOutlinedIcon,
      disabled: disabled || busy,
      renderMenu: (menu) => <UsageExportMenu {...menu} onDownload={(detail, format) => void download(detail, format)} />,
    },
    note: cut && (
      <Alert severity="info" onClose={() => setCut(null)} sx={{ mb: 2 }}>
        {cut}
      </Alert>
    ),
    feedback,
  };
}
