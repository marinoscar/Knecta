import { useEffect, useMemo, useState } from 'react';

import { getOntology, getSemanticModel } from '../../services/api';
import { hasErrorStatus } from '../../services/errorCodes';
import type { ItemAccess } from '../../types';
import { useItemAccess, type ItemRights } from './useItemAccess';

export type AccessRead = 'not_needed' | 'reading' | 'read' | 'missing' | 'failed';

/**
 * The rights on an ontology or a semantic model that the screen knows by id
 * only: it is read for its `access` when `needed`. Nothing is allowed before
 * that, nor when it cannot be read. `read` says how the reading went; `missing`
 * is a 404: no such item, or none this person has access to.
 */
export function useReadAccess(type: 'ontology' | 'semantic_model', id: string | null | undefined, needed: boolean): ItemRights & { read: AccessRead } {
  const [read, setRead] = useState<{ id: string; item: { access?: ItemAccess } | null; outcome: AccessRead } | null>(null);
  useEffect(() => {
    if (!id || !needed) return undefined;
    let live = true;
    const request: Promise<{ access?: ItemAccess }> = type === 'ontology' ? getOntology(id) : getSemanticModel(id);
    request.then(
      (item) => live && setRead({ id, item, outcome: 'read' }),
      (error: unknown) => live && setRead({ id, item: null, outcome: hasErrorStatus(error, 404) ? 'missing' : 'failed' }),
    );
    return () => {
      live = false;
    };
  }, [type, id, needed]);
  const known = !!read && read.id === id;
  const rights = useItemAccess(type, known ? read.item : null);
  const outcome: AccessRead = known ? read.outcome : needed && id ? 'reading' : 'not_needed';
  return useMemo(() => ({ ...rights, read: outcome }), [rights, outcome]);
}
