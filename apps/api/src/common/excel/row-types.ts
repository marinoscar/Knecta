/**
 * What an import of a workbook says about its rows (XL.5, XL.8): the changes it
 * would make and the problems it found. Shared by the semantic model and the
 * ontology overlay.
 */

export type RowChangeType = 'added' | 'changed' | 'renamed' | 'removed';

export interface RowChange<Kind extends string = string> {
  kind: Kind;
  /** The key after the import; of a removed element, its stored key. */
  key: string;
  /** The stored key, when the import gives the element another one. */
  previousKey?: string;
  change: RowChangeType;
  /** Headers of the columns that change; never their texts. */
  fields: string[];
  /** The sheet as Excel names it. */
  sheet: string;
  /** The Excel row number; null for an element no row stands for. */
  row: number | null;
  /** What people call it (`Sales order › Order total`), and what they called it before a rename. */
  title: string;
  previousTitle?: string;
  /** A rename: how many elements follow the new name. */
  followed?: { relationships: number; metrics: number };
  /** The element was also changed in Knecta after the export; set by the check job. */
  changedSince?: boolean;
}

export interface RowProblem<Code extends string = string> {
  severity: 'error' | 'warning';
  code: Code;
  sheet: string | null;
  row: number | null;
  /** The column header. */
  column: string | null;
  message: string;
}
