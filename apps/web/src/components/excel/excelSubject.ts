/**
 * What the Excel screens work on. A semantic model, a new model and (XL.10) a
 * business ontology differ only in this: the routes, the words and where the
 * history of a version is.
 */
import { modelExcelRoutes, newModelExcelRoutes, type ExcelRoutes } from '../../services/excelWorkbooks';
import { modelHistoryPaths } from '../history/historyPaths';
import type { ExcelStepWords } from './excelText';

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
}

export const modelExcelSubject = (id: string, name: string): ExcelSubject => ({
  routes: modelExcelRoutes(id),
  noun: 'model',
  name,
  versionPath: (version) => modelHistoryPaths(id).version(version),
});

export const newModelExcelSubject: ExcelSubject = { routes: newModelExcelRoutes, noun: 'model', name: '', isNew: true };
