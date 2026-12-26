import { useCallback, useEffect, useRef, useState } from 'react';
import { keyLabel } from '../components/semantic-models/modelSources';
import { getSemanticModel } from '../services/api';
import type { SemanticModelSource } from '../types';
import { usePermissions } from './usePermissions';

export interface ModelSources {
  /** null until they are read, and when they cannot be. */
  sources: SemanticModelSource[] | null;
  /** The connection's name for a source key; the key while the name is not known. */
  nameOf: (key: string) => string;
  /** Reads them once and answers them; null when that fails or the reader may not. Never rejects. */
  load: () => Promise<SemanticModelSource[] | null>;
}

/**
 * The connections of a semantic model, by source key (#648). They are read
 * only when `needed`, or by `load`: what stands on one connection names none,
 * so it sends no request. A new `semanticModelId` starts again.
 */
export function useModelSources(semanticModelId: string | null | undefined, needed = false): ModelSources {
  const { hasPermission } = usePermissions();
  const canRead = hasPermission('semantic_models:read');
  const [read, setRead] = useState<{ id: string; sources: SemanticModelSource[] | null } | null>(null);
  const request = useRef<{ id: string; answer: Promise<SemanticModelSource[] | null> } | null>(null);

  const load = useCallback(async () => {
    if (!semanticModelId || !canRead) return null;
    if (request.current?.id === semanticModelId) return request.current.answer;
    const answer = getSemanticModel(semanticModelId).then(
      (model) => model.sources ?? null,
      () => null,
    );
    const own = { id: semanticModelId, answer };
    request.current = own;
    const sources = await answer;
    if (request.current === own) {
      // After a failure the next use asks again
      if (sources === null) request.current = null;
      setRead({ id: semanticModelId, sources });
    }
    return sources;
  }, [semanticModelId, canRead]);

  // An answer that comes after the unmount is not kept.
  useEffect(
    () => () => {
      request.current = null;
    },
    [],
  );
  useEffect(() => {
    if (needed) void load();
  }, [needed, load]);

  const sources = read && read.id === semanticModelId ? read.sources : null;
  const nameOf = useCallback((key: string) => keyLabel(key, sources ?? []), [sources]);
  return { sources, nameOf, load };
}
