// Runs a diagnostics download and reports it: the file is saved, a failure
// (a 429 with its wait included) shows in the error snackbar.
import { useCallback, useState, type ReactNode } from 'react';
import { useSaveFeedback } from '../settings/useSaveFeedback';
import type { DiagnosticsFile } from '../../types/diagnostics';
import { saveBlob } from '../../utils/saveBlob';

export interface DiagnosticsDownload {
  /** Fetch and save; resolves with the file, or null when it failed (the error is shown). `noun` names what is downloaded, "Diagnostics" by default. */
  run: (fetchFile: () => Promise<DiagnosticsFile>, noun?: string) => Promise<DiagnosticsFile | null>;
  busy: boolean;
  /** The snackbars; render once. */
  feedback: ReactNode;
}

export function useDiagnosticsDownload(): DiagnosticsDownload {
  const { succeed, fail, feedback } = useSaveFeedback();
  const [busy, setBusy] = useState(false);

  const run = useCallback(
    async (fetchFile: () => Promise<DiagnosticsFile>, noun = 'Diagnostics') => {
      setBusy(true);
      try {
        const file = await fetchFile();
        saveBlob(file.blob, file.filename);
        succeed(`${noun} downloaded`);
        return file;
      } catch (err) {
        fail(err, `Failed to download ${noun.toLowerCase()}`);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [succeed, fail],
  );

  return { run, busy, feedback };
}
