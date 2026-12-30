/** Whether a semantic model already has a name, compared without case. The server decides on submit; this says it earlier. */
import { useCallback, useRef, useState } from 'react';
import { getSemanticModels } from '../../../services/api';

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export interface ModelNameCheck {
  /** The name is known to be taken. */
  taken: (name: string) => boolean;
  /** Asks once per name. False when it is free, or when it could not be checked. */
  check: (name: string) => Promise<boolean>;
}

/** `refusedName`: a name the server already refused as taken. */
export function useModelNameCheck(refusedName: string | null = null): ModelNameCheck {
  const [takenName, setTakenName] = useState<string | null>(null);
  const last = useRef<{ name: string; answer: Promise<boolean> } | null>(refusedName === null ? null : { name: refusedName, answer: Promise.resolve(true) });

  const check = useCallback((name: string): Promise<boolean> => {
    const asked = name.trim();
    if (!asked) return Promise.resolve(false);
    if (last.current && same(last.current.name, asked)) return last.current.answer;
    const answer = getSemanticModels({ search: asked, pageSize: 100 })
      .then(({ items }) => {
        const taken = items.some((m) => same(m.name, asked));
        if (taken) setTakenName(asked);
        return taken;
      })
      .catch(() => {
        // Not known: asked again next time
        last.current = null;
        return false;
      });
    last.current = { name: asked, answer };
    return answer;
  }, []);

  return { taken: (name) => [takenName, refusedName].some((v) => v !== null && same(v, name)), check };
}
