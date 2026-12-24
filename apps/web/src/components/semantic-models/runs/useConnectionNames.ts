/** Names of the connections, for screens that hold their ids only (#646). Not known without `connections:read`, or when the read fails. */
import { useCallback, useEffect, useState } from 'react';
import { usePermissions } from '../../../hooks/usePermissions';
import { listCatalogConnections } from '../../../services/catalog';
import type { ConnectionNameOf } from './runSources';

export function useConnectionNames(enabled = true): ConnectionNameOf {
  const canRead = usePermissions().hasPermission('connections:read');
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!enabled || !canRead) return;
    let live = true;
    listCatalogConnections()
      .then((list) => live && setNames(new Map(list.map((c) => [c.id, c.name]))))
      // The database is shown in place of the name
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [enabled, canRead]);
  return useCallback((id) => names.get(id) ?? null, [names]);
}
