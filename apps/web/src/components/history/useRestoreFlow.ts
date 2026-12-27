/**
 * The order of a restore (#1175): a dry run first, always; then, on the
 * person's confirmation, the restore over exactly the version that was
 * previewed. When somebody changed the subject in between, the dry run runs
 * again and nothing is written.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { isStaleRestore, type RestoreRefusal } from '../../services/changeHistory';
import { refusalOfError, restoreErrorText } from './restoreText';

export interface RestoreFlow<P> {
  /** Null while it is read. */
  preview: P | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  /** The subject changed, so this is not the first preview. */
  changed: boolean;
  /** Why the restore was refused although its preview allowed it. */
  refusals: RestoreRefusal[];
  look: () => void;
  confirm: () => void;
}

interface Options<P, R> {
  /** The dry run; `seen` is the version the person has seen. */
  preview: (seen?: number) => Promise<P>;
  /** The restore; `previewed` is the version it is made over. */
  restore: (previewed: number) => Promise<R>;
  seen?: number;
  onRestored: (result: R, preview: P) => void;
}

/** Previews when it mounts, so a dialog mounts it once for each thing it restores. */
export function useRestoreFlow<P extends { nextVersion: number }, R>(options: Options<P, R>): RestoreFlow<P> {
  const latest = useRef(options);
  latest.current = options;
  const run = useRef(0);
  const [state, setState] = useState<Omit<RestoreFlow<P>, 'look' | 'confirm'>>({ preview: null, loading: true, saving: false, error: null, changed: false, refusals: [] });

  const look = useCallback(async (seen?: number, wasChanged = false) => {
    const own = ++run.current;
    const isLatest = () => own === run.current;
    setState({ preview: null, loading: true, saving: false, error: null, changed: wasChanged, refusals: [] });
    try {
      const preview = await latest.current.preview(seen);
      if (isLatest()) setState((s) => ({ ...s, preview, loading: false }));
    } catch (err) {
      if (!isLatest()) return;
      if (seen !== undefined && isStaleRestore(err)) return void look(undefined, true);
      setState((s) => ({ ...s, loading: false, error: restoreErrorText(err, false) }));
    }
  }, []);

  useEffect(() => {
    void look(latest.current.seen);
    return () => {
      run.current += 1;
    };
  }, [look]);

  const again = useCallback(() => void look(), [look]);
  const { preview, saving } = state;
  const confirm = async () => {
    if (!preview || saving) return;
    const own = run.current;
    setState((s) => ({ ...s, saving: true, error: null }));
    try {
      const result = await options.restore(preview.nextVersion - 1);
      // Also after the page was left: the restore is stored, and nobody is there to be told
      if (own === run.current) options.onRestored(result, preview);
    } catch (err) {
      if (own !== run.current) return;
      if (isStaleRestore(err)) return void look(undefined, true);
      const refusal = refusalOfError(err);
      setState((s) => ({ ...s, saving: false, refusals: refusal ? [refusal] : [], error: refusal ? null : restoreErrorText(err, true) }));
    }
  };

  return { ...state, look: again, confirm: () => void confirm() };
}
