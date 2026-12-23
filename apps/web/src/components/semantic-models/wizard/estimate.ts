/** What the "Selected" panel says about the size of a run. */
import { useEffect, useState } from 'react';
import { usePermissions } from '../../../hooks/usePermissions';
import { api } from '../../../services/api';
import type { SystemSettings } from '../../../types';

/** The default of `semanticModel.describe.columnsPerCall` in the API's settings schema. */
export const DEFAULT_COLUMNS_PER_CALL = 40;

/** How many columns one AI call describes. Only who may read the system settings can know it; for others it is the default, and `known` is false. */
export function useColumnsPerCall(): { columnsPerCall: number; known: boolean } {
  const canRead = usePermissions().hasPermission('system_settings:read');
  const [value, setValue] = useState<number | null>(null);
  useEffect(() => {
    if (!canRead) return;
    let live = true;
    api
      .get<SystemSettings>('/system-settings')
      .then((s) => {
        const v = s.semanticModel?.describe?.columnsPerCall;
        if (live && typeof v === 'number' && v > 0) setValue(v);
      })
      // The estimate falls back to the default, and says so
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [canRead]);
  return { columnsPerCall: value ?? DEFAULT_COLUMNS_PER_CALL, known: value !== null };
}

const n = (v: number) => v.toLocaleString('en-US');

/** "5 to 8 minutes": about a minute per call of `columnsPerCall` columns, give or take a fifth. */
export function timeRange(columns: number, columnsPerCall: number): string {
  const calls = columns / columnsPerCall;
  const low = Math.max(1, Math.floor(calls * 0.8));
  const high = Math.max(low + 1, Math.ceil(calls * 1.2));
  if (low < 120) return `${n(low)} to ${n(high)} minutes`;
  return `${n(Math.floor(low / 60))} to ${n(Math.ceil(high / 60))} hours`;
}
