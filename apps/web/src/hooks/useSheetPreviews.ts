import { useCallback, useRef, useState } from 'react';
import { getExcelSheetPreview } from '../services/api';
import type { SheetConfig, SheetPreviewResult } from '../types';

export interface SheetPreviewState {
  /** The range and header option this preview answers (`sheetPreviewKey`). */
  key: string;
  data: SheetPreviewResult | null;
  isLoading: boolean;
  error: string | null;
}

/** What of a sheet's configuration changes its preview. */
export function sheetPreviewKey({ range, hasHeader }: SheetConfig): string {
  return JSON.stringify([
    range?.startRow,
    range?.endRow,
    range?.startCol,
    range?.endCol,
    hasHeader ?? true,
  ]);
}

/** The previews of the sheets of one Excel import, by sheet name. */
export function useSheetPreviews(importId: string | undefined) {
  const [previews, setPreviews] = useState<Record<string, SheetPreviewState>>({});
  /** The last request per sheet: an earlier one that answers late is dropped. */
  const latest = useRef<Record<string, number>>({});

  const load = useCallback(
    async (config: SheetConfig) => {
      if (!importId) return;
      const { sheetName, range } = config;
      const key = sheetPreviewKey(config);
      const request = (latest.current[sheetName] ?? 0) + 1;
      latest.current[sheetName] = request;
      const put = (state: Omit<SheetPreviewState, 'key'>) => {
        if (latest.current[sheetName] !== request) return;
        setPreviews((prev) => ({ ...prev, [sheetName]: { key, ...state } }));
      };

      put({ data: null, isLoading: true, error: null });
      try {
        // Rows and columns are 1-based on screen and 0-based in the API
        const apiRange = range ? {
          startRow: range.startRow - 1,
          endRow: range.endRow != null ? range.endRow - 1 : undefined,
          startCol: range.startCol - 1,
          endCol: range.endCol != null ? range.endCol - 1 : undefined,
        } : undefined;
        const data = await getExcelSheetPreview(importId, {
          sheetName,
          range: apiRange,
          hasHeader: config.hasHeader ?? true,
          limit: 20,
        });
        put({ data, isLoading: false, error: null });
      } catch (err) {
        put({ data: null, isLoading: false, error: err instanceof Error ? err.message : 'Preview failed' });
      }
    },
    [importId],
  );

  return { previews, load };
}
