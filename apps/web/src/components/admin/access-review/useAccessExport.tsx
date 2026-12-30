import FileDownloadOutlinedIcon from '@mui/icons-material/FileDownloadOutlined';
import { Alert } from '@mui/material';
import { useState, type ReactNode } from 'react';

import { downloadAccessReview, type AccessExportFormat, type AccessReviewFilters } from '../../../services/accessReview';
import type { PageAction } from '../../../ui';
import { saveBlob } from '../../../utils/saveBlob';
import { useSaveFeedback } from '../../settings/useSaveFeedback';

/** The most rows one file holds. */
const EXPORT_MAX_ROWS = 100_000;

/** The Export action of the access review, with the filters of the list. `note` says when a file was cut. */
export function useAccessExport(filters: AccessReviewFilters): { action: PageAction; note: ReactNode; feedback: ReactNode } {
  const { succeed, fail, feedback } = useSaveFeedback();
  const [busy, setBusy] = useState(false);
  const [cut, setCut] = useState<string | null>(null);

  const download = async (format: AccessExportFormat) => {
    setBusy(true);
    setCut(null);
    try {
      const file = await downloadAccessReview(filters, format);
      saveBlob(file.blob, file.filename);
      succeed('Access exported');
      if (file.truncated) {
        const count = (file.count ?? EXPORT_MAX_ROWS).toLocaleString('en-US');
        const of = file.total === null ? '' : ` of ${file.total.toLocaleString('en-US')}`;
        setCut(`The file holds only the first ${count}${of} rows. Use the filters to export the rest in parts.`);
      }
    } catch (err) {
      fail(err, 'The export failed. Try again.');
    }
    setBusy(false);
  };

  return {
    action: {
      key: 'export',
      label: 'Export',
      Icon: FileDownloadOutlinedIcon,
      disabled: busy,
      menu: [
        { key: 'xlsx', label: 'Excel', secondary: 'One row for each way a person has access', onClick: () => void download('xlsx') },
        { key: 'csv', label: 'CSV', secondary: 'The same as text', onClick: () => void download('csv') },
      ],
    },
    note: cut && (
      <Alert severity="info" onClose={() => setCut(null)}>
        {cut}
      </Alert>
    ),
    feedback,
  };
}
