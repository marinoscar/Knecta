/**
 * The words of the two package flows of an ontology: the import screens (#1514:
 * steps, codes, who may do it) and the export (OSL.10, #1513: the four choices,
 * the steps and codes of its job, and what a package never holds).
 */
import type { OntologyPackage } from '../../../services/ontologyPackages';
import type { ProgressStep } from '../../../ui';
import { codeText, plural, progressSteps, UNKNOWN_CODE, type ExcelStepWords } from '../../excel/excelText';

export const PACKAGE_PERMISSIONS = ['ontologies:write', 'semantic_models:write', 'connections:read'] as const;

const PERMISSION_WORDS: Record<(typeof PACKAGE_PERMISSIONS)[number], string> = {
  'ontologies:write': 'create and change ontologies',
  'semantic_models:write': 'create and change semantic models',
  'connections:read': 'see connections',
};

/** What is missing and who can do it; null with every permission. */
export function missingPermissionText(hasPermission: (permission: string) => boolean): string | null {
  const missing = PACKAGE_PERMISSIONS.filter((p) => !hasPermission(p)).map((p) => PERMISSION_WORDS[p]);
  if (missing.length === 0) return null;
  const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`;
  return `Importing a package creates a semantic model and an ontology. Your role cannot ${list}. Ask an administrator to change your role, or ask someone whose role can to import it.`;
}

export const PACKAGE_STEPS: Record<string, ExcelStepWords> = {
  open_package: { title: 'Open the package' },
  check_files: { title: 'Check the files' },
  check_content: { title: 'Check what is inside', detail: 'Concepts, tables and data links' },
  look_up_tables: { title: 'Look up the tables', detail: 'On your connections, by name only', unit: 'table' },
  check_model: { title: 'Check the semantic model', detail: 'Fields, joins and metrics' },
  check_links: { title: 'Check the data links' },
  create_model: { title: 'Create the semantic model', unit: 'table' },
  create_ontology: { title: 'Create the ontology' },
  import_concepts: { title: 'Import the concepts', unit: 'concept' },
  connect_data: { title: 'Connect the data' },
  link_concepts: { title: 'Link the concepts to their tables' },
};

/** Codes of a failed job and of the refusals of the package routes. */
export const PACKAGE_CODES: Record<string, string> = {
  PACKAGE_UNREADABLE: 'This file could not be read as a Knecta package. Choose the .knecta.zip file that Knecta exported.',
  PACKAGE_TOO_LARGE: 'The package is too large. A package of at most 20 MB can be read.',
  PACKAGE_ENTRY_REFUSED: 'The package holds a file that Knecta does not accept, so nothing was read.',
  PACKAGE_VERSION_UNSUPPORTED: 'This package was written by a version of Knecta that this one cannot read. Export it again with a matching version.',
  PACKAGE_DAMAGED: 'The package is damaged: its files do not match what it says they are. Export it again.',
  PACKAGE_TOO_COMPLEX: 'The package is too complex to read.',
  PACKAGE_READ_TOO_SLOW: 'Reading the package took too long.',
  PACKAGE_READER_STOPPED: 'Reading the package stopped unexpectedly. Upload it again.',
  PACKAGE_INVALID: 'The package holds things Knecta cannot import. They are listed below.',
  PACKAGE_FILE_GONE: 'The package is no longer kept. Upload it again.',
  PACKAGE_PERMISSION_LOST: 'Your role can no longer import a package. Ask an administrator.',
  PACKAGE_CONNECTION_ACCESS_LOST: 'You can no longer use a connection that was chosen. Ask its owner to share it, or choose another one.',
  PACKAGE_ITEM_DELETED: 'Something this import had made was deleted, so it cannot go on.',
  PACKAGE_BUILD_FAILED: 'The ontology could not be built on the semantic model. Nothing is wrong with your package.',
  PACKAGE_LIMIT: 'You have as many packages being imported as Knecta keeps. Finish or cancel one first.',
  PACKAGE_NOT_FOUND: 'This package is no longer kept.',
  PACKAGE_JOB_RUNNING: 'This package is still being worked on.',
  PACKAGE_NOT_READ: 'The package has not been read yet.',
  PACKAGE_IMPORT_STARTED: 'The import of this package has already started.',
  PACKAGE_NOT_CHECKED: 'Check the package before you import it.',
  PACKAGE_NOT_STOPPED: 'There is nothing to continue.',
  PACKAGE_NOT_RUNNING: 'It has already ended.',
  SEMANTIC_MODEL_NAME_TAKEN: 'A semantic model already has this name. Choose another one.',
  ONTOLOGY_NAME_TAKEN: 'An ontology already has this name. Choose another one.',
  SEMANTIC_MODEL_DELETING: 'The semantic model is being deleted.',
  ONTOLOGY_DELETING: 'The ontology is being deleted.',
  ONTOLOGY_BUILDING: 'The ontology is being built. Try again when the build has ended.',
  ONTOLOGY_HAS_SEMANTIC_MODEL: 'The ontology already has a semantic model.',
  LLM_NOT_CONFIGURED: 'No AI model is set up. Ask an administrator to add one.',
  TOKEN_BUDGET_EXCEEDED: 'You reached your daily AI budget. Try again tomorrow.',
  OSSIE_VERSION_UNSUPPORTED: 'The semantic model in the package is of a version that Knecta cannot read.',
  SOURCE_SEVERAL_DATABASES: 'This source covers several databases and cannot become one. Choose its connection, and it keeps its databases.',
  SOURCE_NOT_DISCOVERABLE: 'The tables of this connection cannot be listed. Choose another connection.',
  interrupted: 'The work was interrupted before it ended. Try again.',
  internal: 'Something went wrong on our side. Try again.',
};

const own = (code: string) => Object.prototype.hasOwnProperty.call(PACKAGE_CODES, code);

/** The sentence of a code; one of a family (`IMPORT_*`, `SOURCE_*`) gets the family's. */
export function packageCodeText(code: string | null | undefined): string {
  if (!code) return UNKNOWN_CODE;
  if (own(code)) return PACKAGE_CODES[code];
  if (code.startsWith('IMPORT_')) return 'The semantic model in the package could not be imported.';
  if (code.startsWith('SOURCE_')) return 'A connection that was chosen does not fit the package. Choose another one and check again.';
  return codeText(code);
}

/** What to say for a request that failed. */
export function packageErrorText(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && (own(code) || /^(IMPORT|SOURCE)_/.test(code))) return packageCodeText(code);
  if ((err as { status?: unknown } | null)?.status === 413) return PACKAGE_CODES.PACKAGE_TOO_LARGE;
  if ((err as { status?: unknown } | null)?.status === 429) return 'Too many tries in one minute. Wait a moment and try again.';
  return err instanceof Error && err.message ? err.message : UNKNOWN_CODE;
}

const names = (list: string[]) => (list.length < 2 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/** The steps of the card, each with what it works on. `connectionNames` are those chosen. */
export function packageSteps(pkg: OntologyPackage, connectionNames: string[]): ProgressStep[] {
  const { manifest, links, choices } = pkg;
  const stopped = pkg.status === 'stopped';
  return progressSteps(pkg.progress, PACKAGE_STEPS).map((step) => {
    let detail = step.detail;
    if (step.key === 'look_up_tables' && connectionNames.length > 0) detail = `In ${names(connectionNames)}, by name only`;
    if (step.key === 'check_links' && links) detail = plural(links.total, 'data link');
    if (step.key === 'create_model') detail = choices?.modelName ?? detail;
    if (step.key === 'create_ontology') detail = choices?.ontologyName ?? detail;
    if (step.key === 'import_concepts' && manifest) detail = plural(manifest.ontology.concepts, 'concept');
    if (step.key === 'connect_data' && choices?.modelName) detail = `Build the ontology on ${choices.modelName}`;
    if (step.key === 'link_concepts' && links) detail = plural(links.total, 'data link');
    if (stopped && step.state === 'failed') {
      const code = pkg.progress.steps.find((s) => s.key === step.key)?.errorCode ?? pkg.errorCode;
      return { ...step, detail: packageCodeText(code), stateText: 'Stopped' };
    }
    return { ...step, detail };
  });
}

/* ------------------------------------------------------------------ export */

export const PACKAGE_EXPORT_STEPS: Record<string, ExcelStepWords> = {
  read_content: { title: 'Read the ontology', detail: 'Concepts, relationships, rules and data links', unit: 'concept' },
  read_model: { title: 'Read the semantic model', detail: 'Tables, fields, joins and metrics', unit: 'table' },
  write_package: { title: 'Write the package', detail: 'One file, without passwords or data' },
  store_file: { title: 'Keep it ready for you', detail: 'Kept for 24 hours' },
};

export const HIDDEN_MODEL_REASON = 'You cannot use the semantic model behind this ontology, so you cannot export them together.';
export const ROLE_REASON = 'Your role cannot open semantic models, so it cannot export a package.';

export const PACKAGE_EXPORT_CODES: Record<string, string> = {
  PACKAGE_MODEL_NO_ACCESS: HIDDEN_MODEL_REASON,
  package_model_no_access: HIDDEN_MODEL_REASON,
  EXCEL_JOB_RUNNING: 'A file of yours is still being worked on. Wait for it to end, or stop it.',
  EXCEL_FILE_NOT_READY: 'The package is not ready to download. Export it again.',
  subject_deleting: 'The ontology is being deleted, so no package was made.',
};

export const NOT_INCLUDED =
  'Your data, passwords and connection settings. Verified questions, the notes and files behind the semantic model, review decisions, check-up results, chats, sharing and history stay here too.';
