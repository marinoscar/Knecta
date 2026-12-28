/** A layer and the workbook of it, as the reader gives one back, for the tests of the overlay (#1265). */
import type { CellText, ReadWorkbook } from '../../../../common/excel/workbook.types';
import { composeNew, type ComposeBody } from '../../business-compose';
import type { ConceptDocument, ConceptMapping, OntologyDocument } from '../../business.types';
import { overlayOntology, type OntologyOverlayResult, type OverlayLayer } from '../ontology-overlay';
import { ontologyRows } from '../ontology-workbook';

export const semanticModel = {
  version: '0.1.1',
  semantic_model: [
    {
      name: 'shop',
      datasets: [
        { name: 'products', source: 'db.s.products', primary_key: ['id'], fields: ['id', 'name', 'price'].map(field) },
        { name: 'orders', source: 'db.s.orders', primary_key: ['id'], fields: ['id', 'product_id', 'total'].map(field) },
      ],
      relationships: [{ name: 'orders_to_products', from: 'orders', to: 'products', from_columns: ['product_id'], to_columns: ['id'] }],
    },
  ],
};
function field(name: string) {
  return { name, expression: { dialects: [{ dialect: 'ANSI_SQL', expression: name }] } };
}

export const body = (displayName: string, more: Partial<ComposeBody> = {}): ComposeBody => ({
  displayName,
  synonyms: [],
  attributes: [],
  relationships: [],
  ...more,
});

export interface Docs {
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
}

export function composed(...bodies: ComposeBody[]): Docs {
  let docs: Docs = { ontology: { name: 'Shop', concepts: [] } as OntologyDocument, mappings: [] };
  for (const b of bodies) {
    const next = composeNew(docs, b);
    docs = { ontology: next.ontology, mappings: next.mappings };
  }
  return docs;
}

export function layerOf({ ontology, mappings }: Docs, model: unknown = semanticModel): OverlayLayer {
  const concepts = ontology.concepts.map((document: ConceptDocument, position) => ({
    id: `id-${document.name}`,
    name: document.name,
    version: 1,
    origin: 'user' as const,
    reviewStatus: 'reviewed' as const,
    position,
    updatedAt: new Date(0),
    document,
    mapping: mappings.find((m) => m.concept === document.name) ?? null,
  }));
  return {
    ontology: {
      id: 'o1',
      name: 'Shop',
      description: null,
      semanticModelId: model ? 'm1' : null,
      semanticModelName: model ? 'shop' : null,
      semanticModel: model ?? undefined,
    },
    document: ontology,
    mappings,
    concepts,
  };
}

type Cells = Record<string, CellText>;
export type Sheets = Record<'domains' | 'concepts' | 'attributes' | 'relationships', { id: string | null; row: number; cells: Cells }[]>;

/** The rows an export of the layer writes, ready to be edited. */
export function sheetsOf(layer: OverlayLayer): Sheets {
  const rows = ontologyRows(layer);
  const of = (list: { id?: string | null; cells: Cells }[]) => list.map((r, i) => ({ id: r.id ?? null, row: i + 6, cells: { ...r.cells } }));
  return { domains: of(rows.domains), concepts: of(rows.concepts), attributes: of(rows.attributes), relationships: of(rows.relationships) };
}

export const workbookOf = (sheets: Sheets): ReadWorkbook => ({
  meta: {},
  sheets: Object.fromEntries(Object.entries(sheets).map(([key, rows]) => [key, { missingColumns: [], rows }])),
});

export function overlay(layer: OverlayLayer, sheets: Sheets, mode: 'merge' | 'replace' = 'merge'): Promise<OntologyOverlayResult> {
  return overlayOntology({ layer, workbook: workbookOf(sheets), mode });
}

/** A new row, for a column set by key. */
export const newRow = (cells: Cells, row: number) => ({ id: null, row, cells });
