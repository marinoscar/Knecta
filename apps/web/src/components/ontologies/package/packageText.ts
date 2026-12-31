/**
 * The words of the export of an ontology and of its package (OSL.10, #1513):
 * the four choices, the steps and codes of the package job, and what a package
 * never holds.
 */
import type { ExcelStepWords } from '../../excel/excelText';

export const PACKAGE_STEPS: Record<string, ExcelStepWords> = {
  read_content: { title: 'Read the ontology', detail: 'Concepts, relationships, rules and data links', unit: 'concept' },
  read_model: { title: 'Read the semantic model', detail: 'Tables, fields, joins and metrics', unit: 'table' },
  write_package: { title: 'Write the package', detail: 'One file, without passwords or data' },
  store_file: { title: 'Keep it ready for you', detail: 'Kept for 24 hours' },
};

export const HIDDEN_MODEL_REASON = 'You cannot use the semantic model behind this ontology, so you cannot export them together.';
export const ROLE_REASON = 'Your role cannot open semantic models, so it cannot export a package.';

export const PACKAGE_CODES: Record<string, string> = {
  PACKAGE_MODEL_NO_ACCESS: HIDDEN_MODEL_REASON,
  package_model_no_access: HIDDEN_MODEL_REASON,
  EXCEL_JOB_RUNNING: 'A file of yours is still being worked on. Wait for it to end, or stop it.',
  EXCEL_FILE_NOT_READY: 'The package is not ready to download. Export it again.',
  subject_deleting: 'The ontology is being deleted, so no package was made.',
};

export const NOT_INCLUDED =
  'Your data, passwords and connection settings. Verified questions, the notes and files behind the semantic model, review decisions, check-up results, chats, sharing and history stay here too.';
