/**
 * What the Excel screens work on. A semantic model, a new model and (XL.10) a
 * business ontology differ only in this: the routes, the words and where the
 * history of a version is.
 */
import type { ReactNode } from 'react';
import {
  modelExcelRoutes,
  modelFileRoutes,
  newModelExcelRoutes,
  newModelFileRoutes,
  ontologyExcelRoutes,
  ontologyFileRoutes,
  type ExcelJob,
  type ExcelRoutes,
} from '../../services/excelWorkbooks';
import { businessHistoryPaths, modelHistoryPaths } from '../history/historyPaths';
import { fileProblem } from '../ontologies/fileRules';
import type { SemanticModelSource } from '../../types';
import { codeText, FILE_STEPS, MODEL_FILE_CODES, MODEL_FILE_STEPS, ONTOLOGY_CODES, ONTOLOGY_FILE_CODES, ONTOLOGY_STEPS, type ExcelStepWords } from './excelText';

/** What the window says of the file it takes: an Excel workbook, or a YAML or JSON document. */
export interface FileWords {
  /** Its choice in the "Kind of file" control. */
  kind: 'excel' | 'yaml';
  /** The address parameter of "Work in progress" (`?excel=<jobId>`). */
  param: 'excel' | 'document';
  noun: 'workbook' | 'file';
  accept: string;
  /** Why this file cannot be checked, or null. */
  problem: (file: File, codeWords?: Record<string, string>) => string | null;
  dropTitle: string;
  dropHint: string;
  inputLabel: string;
  none: string;
  /** Empty when there is no file to start from. */
  templateLink: string;
  /** Heads the card of an import. */
  importLabel: string;
  /** What to do about a file with problems. */
  fix: string;
  /** A second, optional file with the data links. */
  linksFile?: boolean;
  /** A job that ends within a second shows its result with no progress card. */
  quick?: boolean;
}

export const WORKBOOK_WORDS: FileWords = {
  kind: 'excel',
  param: 'excel',
  noun: 'workbook',
  accept: '.xlsx',
  problem: (file, codeWords) =>
    !/\.xlsx$/i.test(file.name) ? 'Choose an .xlsx file.' : file.size > 10 * 1024 * 1024 ? codeText('workbook_too_large', codeWords) : null,
  dropTitle: 'Drop your workbook here',
  dropHint: 'An .xlsx file of at most 10 MB',
  inputLabel: 'Excel workbook file',
  none: 'No workbook yet?',
  templateLink: 'Download a blank template',
  importLabel: 'Excel import',
  fix: 'Fix them in Excel, save, and choose the file again. Nothing was changed in Knecta.',
};

export const DOCUMENT_WORDS: FileWords = {
  kind: 'yaml',
  param: 'document',
  noun: 'file',
  accept: '.yaml,.yml,.json',
  problem: (file) => fileProblem(file, 'yaml'),
  dropTitle: 'Drop your file here',
  dropHint: 'A YAML or JSON file of at most 10 MB',
  inputLabel: 'YAML or JSON file',
  none: 'No file yet?',
  templateLink: 'Download a starter file',
  importLabel: 'File import',
  fix: 'Fix them in the file, save, and choose it again. Nothing was changed in Knecta.',
  quick: true,
};

/** What the card of an export says, for a file that is no Excel workbook (#1513, a package). */
export interface ExportWords {
  /** The card's accessible name. */
  label: string;
  preparing: string;
  stopBody: string;
  /** After "You can leave this page or close the browser." */
  waits: string;
  ready: string;
  stopped: string;
  failed: string;
  /** Rows under a finished export, and no sentence about editing it. */
  details: (job: ExcelJob) => ReactNode;
}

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
  /** The kind of file; an Excel workbook when absent. */
  words?: FileWords;
  /** Of an export that makes something else than a workbook. */
  exportWords?: ExportWords;
  stepWords?: Record<string, ExcelStepWords>;
  /** Sentences of codes that differ from the semantic model's. */
  codeWords?: Record<string, string>;
  /** Set for a business ontology: changes are shown grouped by concept, each with where the concept is. */
  concepts?: { href: (technicalName: string) => string };
  /** Of an existing semantic model: its id and its sources, for the file's questions and links. */
  model?: { id: string; sources: readonly SemanticModelSource[] };
}

export const modelExcelSubject = (id: string, name: string): ExcelSubject => ({
  routes: modelExcelRoutes(id),
  noun: 'model',
  name,
  versionPath: (version) => modelHistoryPaths(id).version(version),
});

export const newModelExcelSubject: ExcelSubject = { routes: newModelExcelRoutes, noun: 'model', name: '', isNew: true };

const MODEL_FILE_WORDS: FileWords = { ...DOCUMENT_WORDS, templateLink: '' };

/** A semantic model's YAML or JSON file: the same screens over the document routes. */
export const modelFileSubject = (id: string, name: string, sources: readonly SemanticModelSource[] = []): ExcelSubject => ({
  ...modelExcelSubject(id, name),
  routes: modelFileRoutes(id),
  words: MODEL_FILE_WORDS,
  stepWords: MODEL_FILE_STEPS,
  codeWords: MODEL_FILE_CODES,
  model: { id, sources },
});

export const newModelFileSubject: ExcelSubject = {
  ...newModelExcelSubject,
  routes: newModelFileRoutes,
  words: MODEL_FILE_WORDS,
  stepWords: MODEL_FILE_STEPS,
  codeWords: MODEL_FILE_CODES,
};

export const ontologyExcelSubject = (id: string, name: string): ExcelSubject => ({
  routes: ontologyExcelRoutes(id),
  noun: 'ontology',
  name,
  versionPath: (version) => businessHistoryPaths(id).version(version),
  stepWords: ONTOLOGY_STEPS,
  codeWords: ONTOLOGY_CODES,
  concepts: { href: (technicalName) => `/ontologies/${id}?concept=${encodeURIComponent(technicalName)}` },
});

/** An ontology's YAML or JSON file: the same screens over the document routes. */
export const ontologyFileSubject = (id: string, name: string): ExcelSubject => ({
  ...ontologyExcelSubject(id, name),
  routes: ontologyFileRoutes(id),
  words: { ...DOCUMENT_WORDS, linksFile: true },
  stepWords: FILE_STEPS,
  codeWords: ONTOLOGY_FILE_CODES,
});
