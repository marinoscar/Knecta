/**
 * The document of a new semantic model from the rows of a workbook (XL.6,
 * #1263; `docs/specs/EXCEL-WORKBOOKS.md`, "A new model from a workbook"): the
 * overlay of the rows over an empty model. Pure.
 */
import { definitionOf } from '../elements/element-document';
import { isQueryDataset, setDatasetQuery, setSourceKey } from '../sources/dataset-source';
import type { CellText, ReadWorkbook } from '../../common/excel/workbook.types';
import { overlayModel, type ModelOverlayResult } from './model-overlay';
import { modelDocumentOr } from './model-report';
import { modelSheetSpecs } from './model-workbook';

const lc = (s: string) => s.trim().toLowerCase();

export function modelFromRows(workbook: ReadWorkbook, name: string): ModelOverlayResult {
  // A model that does not exist has no ids and no sources: rows are matched by name, and
  // a Source key is what the file calls a source, which the person maps to a connection
  const sourceKeys = new Map<string, string>();
  const sheets = Object.fromEntries(
    Object.entries(workbook.sheets).map(([key, sheet]) => [
      key,
      {
        ...sheet,
        rows: sheet.rows.map((row) => {
          if (key !== 'datasets') return { ...row, id: null };
          const { sourceKey, ...cells } = row.cells;
          const dataset = text(cells.name);
          if (dataset && text(sourceKey)) sourceKeys.set(lc(dataset), text(sourceKey));
          return { ...row, id: null, cells };
        }),
      },
    ]),
  );

  const overlay = overlayModel({
    stored: modelDocumentOr(null, name),
    ids: new Map(),
    sources: [],
    databaseType: null,
    workbook: { meta: workbook.meta, sheets },
    mode: 'merge',
  });

  const datasets = (definitionOf(overlay.document)?.datasets ?? []) as { name: string; source?: string }[];
  for (const dataset of datasets) {
    const key = sourceKeys.get(lc(dataset.name));
    if (!key) continue;
    if (isQueryDataset(dataset)) setDatasetQuery(dataset, dataset.source!, [key]);
    else setSourceKey(dataset, key);
  }

  const unreadable = overlay.problems.some((p) => p.code === 'COLUMNS_MISSING' && p.sheet === modelSheetSpecs().datasets.name);
  if (datasets.length === 0 && !unreadable) {
    overlay.problems.push({
      severity: 'error',
      code: 'SHEET_EMPTY',
      sheet: modelSheetSpecs().datasets.name,
      row: null,
      column: null,
      message: 'The Datasets sheet has no rows that can be used. A model needs at least one dataset.',
    });
  }
  return overlay;
}

const text = (value: CellText | undefined): string => (typeof value === 'string' ? value.trim() : '');
