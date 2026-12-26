// Names of the people who asked, for a viewer who may read users. A
// convenience: without them a screen shows what the API sent, or the start of
// the id. A pending invitation is left out: nobody asked with it, and its
// `invite:` id is no user id the API takes as a filter.
import { useEffect, useState } from 'react';

import { usePermissions } from '../../hooks/usePermissions';
import { getUsers } from '../../services/api';

export function useUserNames(): ReadonlyMap<string, string> {
  const { hasPermission } = usePermissions();
  const canReadUsers = hasPermission('users:read');
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    if (!canReadUsers) return;
    let cancelled = false;
    getUsers({ pageSize: 100 })
      .then((res) => {
        if (!cancelled) setNames(new Map(res.items.filter((u) => u.status !== 'invited').map((u) => [u.id, u.displayName || u.providerDisplayName || u.email])));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [canReadUsers]);
  return names;
}
