import { useCallback, useState } from 'react';
import { doctorExportErrorMessage, exportDoctorRun, type DoctorExportFormat } from '../../../services/ontologyDoctorExport';
import { saveBlob } from '../../../utils/saveBlob';

export type DoctorNotify = (message: string, severity: 'success' | 'error') => void;

/** Downloads or copies the report of a check-up and says how it went. One export at a time. */
export function useDoctorExport(ontologyId: string, runId: string, onNotify: DoctorNotify) {
  const [busy, setBusy] = useState(false);

  const download = useCallback(
    async (format: DoctorExportFormat) => {
      setBusy(true);
      try {
        const file = await exportDoctorRun(ontologyId, runId, format);
        saveBlob(file.blob, file.filename);
        onNotify('Report downloaded', 'success');
      } catch (err) {
        onNotify(doctorExportErrorMessage(err), 'error');
      } finally {
        setBusy(false);
      }
    },
    [ontologyId, runId, onNotify],
  );

  const copyJson = useCallback(async () => {
    setBusy(true);
    try {
      const file = await exportDoctorRun(ontologyId, runId, 'json');
      const text = await file.blob.text();
      try {
        await navigator.clipboard.writeText(text);
        onNotify('Report copied to the clipboard', 'success');
      } catch {
        // No clipboard (a page served without HTTPS), or the browser refused it.
        onNotify('The clipboard is not available. Use Download JSON instead.', 'error');
      }
    } catch (err) {
      onNotify(doctorExportErrorMessage(err), 'error');
    } finally {
      setBusy(false);
    }
  }, [ontologyId, runId, onNotify]);

  return { busy, download, copyJson };
}
