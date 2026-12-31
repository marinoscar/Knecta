/**
 * The write of a document import (OSL.8), as the job sees it. Apart from the
 * write service, because only the business controller may reach that: it gives
 * the job of a check or an import a function to call.
 */
import type { BusinessProblem } from '../business-edit';
import type { BusinessLayer } from '../business-ontology-read.service';
import type { ConceptMapping, OntologyDocument } from '../business.types';
import type { DataLinkChoice, DataLinkReport } from '../data-links';
import type { ExportFacts } from '../file-facts';

export interface ImportOutdated {
  exportedVersion: number;
  currentVersion: number;
}

/** What the background job of a document file needs besides the answer (OSL.8). */
export interface DocumentImported {
  /** What the job reads of the answer of `POST /import`. */
  result: {
    layerVersion: number;
    outdated: ImportOutdated | null;
    changed: string[];
    problems: BusinessProblem[];
    valid: boolean;
    dataLinks: DataLinkReport;
    losingData: string[];
  };
  /** The layer the documents were laid over, and what they make of it. */
  before: BusinessLayer;
  ontology: OntologyDocument;
  mappings: ConceptMapping[];
  /** Where the file says it was exported from. */
  facts: ExportFacts | null;
  /** Concepts whose data the file would change: they keep what they have. */
  kept: string[];
  /** The person may not use the semantic model. */
  hidden: boolean;
}

export interface OntologyDocumentWrite {
  /** The parsed documents. */
  ontology: unknown;
  mapping?: unknown;
  mode: 'merge' | 'replace';
  /** True: compute and validate, write nothing. */
  dryRun: boolean;
  /** For change history only. */
  fileName: string;
  dataLinks?: DataLinkChoice;
  onStep: (step: 'check_links' | 'save' | 'update_graph') => Promise<void>;
}

export type ImportOntologyDocument = (request: OntologyDocumentWrite, expectedLayerVersion: number) => Promise<DocumentImported>;
