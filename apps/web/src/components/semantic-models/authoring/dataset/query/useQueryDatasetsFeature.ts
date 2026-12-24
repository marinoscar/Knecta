/**
 * Whether datasets from a query, and their AI draft, are switched on
 * (`semanticModel.queryDatasets.enabled` and `.ai.enabled`, #672).
 *
 * The system settings are read by who may read them (an administrator). For
 * everyone else the switches are not known here: both read as on, and the
 * routes answer 403 `QUERY_DATASETS_DISABLED` or `QUERY_DRAFT_DISABLED`,
 * which the query step shows in words and acts on.
 */
import { useContext, useEffect, useState } from 'react';
import { AuthContext } from '../../../../../contexts/AuthContext';
import { api } from '../../../../../services/api';
import type { SystemSettings } from '../../../../../types';

export interface QueryDatasetsFeature {
  enabled: boolean;
  ai: boolean;
}

const ON: QueryDatasetsFeature = { enabled: true, ai: true };
const OFF: QueryDatasetsFeature = { enabled: false, ai: false };

export function useQueryDatasetsFeature(): QueryDatasetsFeature {
  // Read from the context itself: an editor shown outside a signed-in page has no user, and so no settings to read
  const mayRead = useContext(AuthContext)?.user?.permissions?.includes('system_settings:read') ?? false;
  // Hidden until the switch is read, so a choice that is off never shows for a moment
  const [feature, setFeature] = useState<QueryDatasetsFeature>(mayRead ? OFF : ON);
  useEffect(() => {
    if (!mayRead) {
      setFeature(ON);
      return undefined;
    }
    let current = true;
    api
      .get<SystemSettings>('/system-settings')
      .then((s) => {
        const q = s.semanticModel?.queryDatasets;
        if (current) setFeature({ enabled: q?.enabled !== false, ai: q?.enabled !== false && q?.ai?.enabled !== false });
      })
      .catch(() => current && setFeature(ON));
    return () => {
      current = false;
    };
  }, [mayRead]);
  return feature;
}
