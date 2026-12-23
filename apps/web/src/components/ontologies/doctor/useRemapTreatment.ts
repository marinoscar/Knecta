/**
 * The `remap_field` treatment (OD.16): a finding names the field by its key,
 * and the remap dialog needs the field's review element, so it is looked up
 * when the person presses the button. The dialog opens once it is found.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { listElements } from '../../../services/semanticModelElements';
import type { RemapRequest } from './treatmentLinks';

export interface RemapTarget extends RemapRequest {
  elementId: string;
}

export interface RemapTreatment {
  /** The dialog is open for it. */
  target: RemapTarget | null;
  /** The lookup is under way. */
  pending: boolean;
  start: (request: RemapRequest) => void;
  close: () => void;
}

export function useRemapTreatment({ modelId, onError }: { modelId: string; onError: (message: string) => void }): RemapTreatment {
  const [target, setTarget] = useState<RemapTarget | null>(null);
  const [pending, setPending] = useState(false);
  /** Raised by every lookup and when the tab is left, so a late answer opens nothing. */
  const lookup = useRef(0);
  const report = useRef(onError);
  report.current = onError;

  useEffect(
    () => () => {
      lookup.current += 1;
    },
    [modelId],
  );

  const start = useCallback(
    (request: RemapRequest) => {
      const id = ++lookup.current;
      setPending(true);
      listElements(modelId, { kind: 'field', q: request.fieldKey.slice(0, 200), pageSize: 100 })
        .then((page) => {
          if (id !== lookup.current) return;
          const found = page.items.find((e) => e.key === request.fieldKey);
          if (found) setTarget({ ...request, elementId: found.id });
          else report.current(`The field ${request.fieldKey} is not in this model any more`);
        })
        .catch(() => {
          if (id === lookup.current) report.current(`The field ${request.fieldKey} could not be opened`);
        })
        .finally(() => {
          if (id === lookup.current) setPending(false);
        });
    },
    [modelId],
  );
  const close = useCallback(() => setTarget(null), []);

  return { target, pending, start, close };
}
