import { useEffect, useState } from 'react';

import { getOntology, getSemanticModel } from '../../services/api';
import type { ItemAccess } from '../../types';
import { useItemAccess, type ItemRights } from './useItemAccess';

/**
 * The rights on an ontology or a semantic model that the screen knows by id
 * only: it is read for its `access` when `needed`. Nothing is allowed before
 * that, nor when it cannot be read.
 */
export function useReadAccess(type: 'ontology' | 'semantic_model', id: string | null | undefined, needed: boolean): ItemRights {
  const [read, setRead] = useState<{ id: string; item: { access?: ItemAccess } } | null>(null);
  useEffect(() => {
    if (!id || !needed) return undefined;
    let live = true;
    const request: Promise<{ access?: ItemAccess }> = type === 'ontology' ? getOntology(id) : getSemanticModel(id);
    request.then((item) => live && setRead({ id, item })).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [type, id, needed]);
  return useItemAccess(type, read && read.id === id ? read.item : null);
}
