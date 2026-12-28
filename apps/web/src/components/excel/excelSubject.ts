/**
 * What the Excel screens work on. A semantic model, a new model and (XL.10) a
 * business ontology differ only in this: the routes, the words and where the
 * history of a version is.
 */
import { modelExcelRoutes, newModelExcelRoutes, ontologyExcelRoutes, type ExcelRoutes } from '../../services/excelWorkbooks';
import { businessHistoryPaths, modelHistoryPaths } from '../history/historyPaths';
import { ONTOLOGY_CODES, ONTOLOGY_STEPS, type ExcelStepWords } from './excelText';

export interface ExcelSubject {
  routes: ExcelRoutes;
  /** "model", "ontology": the word in the sentences. */
  noun: string;
  /** For the dialog title and file names. Empty for a new model. */
  name: string;
  /** A subject that does not exist yet: a name is asked for, and there is nothing to merge with. */
  isNew?: boolean;
  /** Where the changes of a version are shown. */
  versionPath?: (version: number) => string;
  stepWords?: Record<string, ExcelStepWords>;
  /** Sentences of codes that differ from the semantic model's. */
  codeWords?: Record<string, string>;
  /** Set for a business ontology: changes are shown grouped by concept, each with where the concept is. */
  concepts?: { href: (technicalName: string) => string };
}

export const modelExcelSubject = (id: string, name: string): ExcelSubject => ({
  routes: modelExcelRoutes(id),
  noun: 'model',
  name,
  versionPath: (version) => modelHistoryPaths(id).version(version),
});

export const newModelExcelSubject: ExcelSubject = { routes: newModelExcelRoutes, noun: 'model', name: '', isNew: true };

export const ontologyExcelSubject = (id: string, name: string): ExcelSubject => ({
  routes: ontologyExcelRoutes(id),
  noun: 'ontology',
  name,
  versionPath: (version) => businessHistoryPaths(id).version(version),
  stepWords: ONTOLOGY_STEPS,
  codeWords: ONTOLOGY_CODES,
  concepts: { href: (technicalName) => `/ontologies/${id}?concept=${encodeURIComponent(technicalName)}` },
});
