/**
 * The write of a workbook import (XL.8, #1265). The types live here, apart from
 * the write service, because only the business controller may reach that: it
 * gives the job of a check or an import a function to call.
 */
import type { ReadWorkbook } from '../../../common/excel/workbook.types';
import type { BusinessProblem } from '../business-edit';
import type { DataLinkChoice, DataLinkReport } from '../data-links';
import type { OntologyOverlayResult } from './ontology-overlay';

export interface OntologyWorkbookWrite {
  workbook: ReadWorkbook;
  mode: 'merge' | 'replace';
  /** True: compute and validate, write nothing. */
  dryRun: boolean;
  fileName: string;
  /** The person's choice; absent: the default for the file's semantic model. */
  dataLinks?: DataLinkChoice;
  /** Told as the write gets there: `check_document` in the check, `save` and `update_graph` in the import. */
  onStep: (step: 'check_document' | 'save' | 'update_graph') => Promise<void>;
}

export interface OntologyWorkbookWritten {
  overlay: OntologyOverlayResult;
  /** Of the resulting documents, by the validator of every write. Empty when a row problem stopped the write. */
  problems: BusinessProblem[];
  /** The layer version the overlay was laid over. */
  baseVersion: number;
  /** The layer version after the write; `baseVersion` when nothing was written. */
  layerVersion: number;
  dataLinks: DataLinkReport;
  /** Removed concepts that had data here. */
  losingData: string[];
}

export type ImportOntologyWorkbook = (request: OntologyWorkbookWrite, expectedLayerVersion: number) => Promise<OntologyWorkbookWritten>;
