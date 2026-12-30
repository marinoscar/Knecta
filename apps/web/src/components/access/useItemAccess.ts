import { useCallback, useContext, useEffect, useMemo, useState } from 'react';

import { AuthContext } from '../../contexts/AuthContext';
import { usePermissions } from '../../hooks/usePermissions';
import { getConnections } from '../../services/api';
import type { AccessLevel, ItemAccess, SharedItemType } from '../../types';

/**
 * What a person may do with one connection, semantic model or ontology. Two
 * locks count, the permission of the role and the level on the item, as in the
 * API (docs/specs/ACCESS-CONTROL.md). Every screen asks here; none works it out.
 */
export interface ItemRights {
  /** Null while there is no item, or when the API did not say. */
  level: AccessLevel | null;
  /** Change it: `edit`, and for a connection `owner`. */
  canEdit: boolean;
  canDelete: boolean;
  /** Start or stop a generation run of a semantic model. */
  canGenerate: boolean;
  /** Test a stored connection. */
  canTest: boolean;
  canShare: boolean;
  /** The reader owns it. */
  mine: boolean;
  /** `hasPermission` for this item: a permission of its area also needs the level. */
  can: (permission: string) => boolean;
}

const AREA: Record<SharedItemType, string> = { connection: 'connections', semantic_model: 'semantic_models', ontology: 'ontologies' };
const RANK: Record<AccessLevel, number> = { use: 1, edit: 2, owner: 3 };

/** The level each permission of an item's area needs. */
const LEVEL_NEEDED: Record<SharedItemType, Record<string, AccessLevel>> = {
  // A connection has no `edit`: who may use it never changes it
  connection: { read: 'use', write: 'owner', test: 'owner', delete: 'owner' },
  semantic_model: { read: 'use', write: 'edit', generate: 'edit', delete: 'owner' },
  ontology: { read: 'use', write: 'edit', delete: 'owner' },
};

type Shared = { access?: ItemAccess } | null | undefined;

export function rightsOf(type: SharedItemType, item: Shared, hasPermission: (permission: string) => boolean, userId: string | undefined): ItemRights {
  const access = item?.access ?? null;
  // An answer without `access` decides nothing here: the API refuses what is not allowed
  const rank = !item ? 0 : access ? RANK[access.level] : RANK.owner;
  const can = (permission: string) => {
    const [area, verb] = permission.split(':');
    if (!hasPermission(permission)) return false;
    return area !== AREA[type] || rank >= RANK[LEVEL_NEEDED[type][verb] ?? 'owner'];
  };
  const of = (verb: string) => can(`${AREA[type]}:${verb}`);
  return {
    level: access?.level ?? null,
    canEdit: of('write'),
    canDelete: of('delete'),
    canGenerate: type === 'semantic_model' && of('generate'),
    canTest: type === 'connection' && of('test'),
    canShare: access?.level === 'owner' && of('write'),
    mine: !!userId && access?.owner?.id === userId,
    can,
  };
}

/** The signed-in person's id; undefined before a session. */
export const useMyId = (): string | undefined => useContext(AuthContext)?.user?.id;

/** For a list: the rights on each of its items. */
export function useItemRights(type: SharedItemType): (item: Shared) => ItemRights {
  const { hasPermission, permissions } = usePermissions();
  const userId = useMyId();
  // `permissions` changes when what `hasPermission` answers changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useCallback((item: Shared) => rightsOf(type, item, hasPermission, userId), [type, permissions, userId]);
}

/** The rights on one item; nothing is allowed while it is not loaded. */
export function useItemAccess(type: SharedItemType, item: Shared): ItemRights {
  const rights = useItemRights(type);
  return useMemo(() => rights(item), [rights, item]);
}

/**
 * Whether the person may create connections, and change where and how one
 * signs in. `said` is `canCreate` of the list of connections; without it,
 * administrators may.
 */
export function useMayCreateConnections(said: boolean | undefined): boolean {
  const { hasPermission, isAdmin } = usePermissions();
  return hasPermission('connections:write') && (said ?? isAdmin);
}

/**
 * The same for a screen without the list: it is asked for `canCreate`, except
 * where the role decides. `asking` until it answers.
 */
export function useCanCreateConnections(): { mayCreate: boolean; asking: boolean; failed: boolean } {
  const { hasPermission, isAdmin } = usePermissions();
  const asks = hasPermission('connections:write') && !isAdmin;
  const [said, setSaid] = useState<boolean | 'failed'>();
  useEffect(() => {
    if (!asks) return undefined;
    let live = true;
    getConnections({ pageSize: 1 }).then(
      ({ canCreate }) => live && setSaid(canCreate === true),
      () => live && setSaid('failed'),
    );
    return () => {
      live = false;
    };
  }, [asks]);
  return { mayCreate: useMayCreateConnections(typeof said === 'boolean' ? said : undefined), asking: asks && said === undefined, failed: asks && said === 'failed' };
}

/** Where a model is read only: its level or the role may be the reason. */
export const READ_ONLY_MODEL = 'You can read this model. Changing it needs “Can edit” access and a role that may edit semantic models.';
