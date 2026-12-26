import { useEffect, useState } from 'react';
import { getDataAgentFeatures } from '../services/api';
import type { DataAgentFeatures } from '../types';

/**
 * The Data Agent switches the chat needs (`GET /api/data-agent/features`,
 * DA4.15): readable by any user with `data_agent:read`, so the chat can hide
 * a control (the diagnostics downloads) without `system_settings:read`. Null
 * until it loads, and when it fails: every switch then reads as off,
 * except feedback, which reads as on unless the API says it is off.
 */
export function useDataAgentFeatures(): DataAgentFeatures | null {
  const [features, setFeatures] = useState<DataAgentFeatures | null>(null);
  useEffect(() => {
    let cancelled = false;
    getDataAgentFeatures()
      .then((f) => {
        if (!cancelled) setFeatures(f);
      })
      .catch(() => {
        if (!cancelled) setFeatures(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return features;
}
