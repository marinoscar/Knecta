// Every word about an ontology build (#695): step titles and descriptions, the
// titles of the outcomes, and one sentence with a next action per error code.
import { ONTOLOGY_DELETING, hasErrorCode } from '../../../services/errorCodes';
import type { Ontology, OntologyBuild, OntologyBuildStep, OntologyBuildStepKey } from '../../../types';
import { CATCHES_UP } from '../../../ui';
import { BUDGET_STOP_STATUS, BUDGET_STOP_TEXT, isBudgetStop } from '../../ai-usage/budgetText';

const STEP_TITLE: Record<OntologyBuildStepKey, string> = {
  load_graph: 'Load tables and fields',
  embed_graph: 'Make data searchable',
  seed_concepts: 'Create business concepts',
  project_concepts: 'Connect concepts to data',
  embed_concepts: 'Make concepts searchable',
};

const STEP_DESCRIPTION: Record<OntologyBuildStepKey, string> = {
  load_graph: 'The data graph: tables and fields',
  embed_graph: 'So questions find the right table and field',
  seed_concepts: 'Drafts you can edit later',
  project_concepts: 'So business terms lead to tables',
  embed_concepts: 'So search works by meaning',
};

/** What a partial build lacks when the step failed, as in "Ready, but …". */
const STEP_MISSING: Record<OntologyBuildStepKey, string> = {
  load_graph: 'the data graph is not complete',
  embed_graph: 'data is not searchable',
  seed_concepts: 'business concepts are missing',
  project_concepts: 'business concepts are not connected',
  embed_concepts: 'business concepts are not searchable',
};

/** What that means for the person. */
const STEP_CONSEQUENCE: Record<OntologyBuildStepKey, string> = {
  load_graph: 'Questions may miss tables and fields until this step succeeds.',
  embed_graph: 'Questions may miss the right table or field until this step succeeds.',
  seed_concepts: 'Answers will not use your business terms until this step succeeds.',
  project_concepts: 'Answers will not use your business terms until this step succeeds.',
  embed_concepts: 'Concepts are found by their words, not by meaning, until this step succeeds.',
};

const ERROR_SENTENCE: Record<string, string> = {
  graph_out_of_memory: 'The graph database ran out of memory: ask your administrator to give it more memory, then try again.',
  graph_unavailable: 'The graph database did not answer: check that it is running, then try again.',
  embedding_failed: 'The embedding service did not answer as expected: check its key and limits, then try again.',
  TOKEN_BUDGET_EXCEEDED: BUDGET_STOP_TEXT,
  timeout: 'This step took too long and was stopped: try again.',
  invalid_model: 'The semantic model has a problem: check the semantic model, then try again.',
  interrupted: 'The server restarted during the build: try again to finish it.',
  internal: 'Something went wrong on the server: try again, and tell your administrator if it happens again.',
  no_embedding_provider: 'No embedding provider is set up: ask your administrator to add one, then rebuild.',
  no_datasets: 'The semantic model has no tables: add some to it, then rebuild.',
};

const GENERAL_ERROR = 'This step did not finish: try again, and tell your administrator if it happens again.';

/** One sentence with a next action. An unknown code gets a general sentence, never the code. */
export function errorText(code: string | null | undefined): string {
  return code && Object.prototype.hasOwnProperty.call(ERROR_SENTENCE, code) ? ERROR_SENTENCE[code] : GENERAL_ERROR;
}

/**
 * Only the first build surely creates the concepts. A rebuild checks those the ontology has; a retry checks them
 * too, or creates them when the first build did not get that far, and the API does not say which.
 */
const checksConcepts = (key: OntologyBuildStepKey, build: Pick<OntologyBuild, 'kind'>) => key === 'seed_concepts' && build.kind !== 'create';

export function stepTitle(key: OntologyBuildStepKey, build: Pick<OntologyBuild, 'kind'>): string {
  return checksConcepts(key, build) ? 'Check business concepts' : STEP_TITLE[key];
}

export function stepDescription(key: OntologyBuildStepKey, build: Pick<OntologyBuild, 'kind'>): string {
  if (!checksConcepts(key, build)) return STEP_DESCRIPTION[key];
  return build.kind === 'retry' ? 'Your concepts are kept; drafts are created if there are none' : 'Your concepts are kept';
}

export const formatCount = (n: number): string => n.toLocaleString('en-US');

/** "6,400 of 10,500"; null for a step that has no count yet. */
export function countText(step: Pick<OntologyBuildStep, 'done' | 'total'>): string | null {
  return step.total > 0 ? `${formatCount(step.done)} of ${formatCount(step.total)}` : null;
}

/** The state of a step in words; "Not started" once the build ended without it. */
export function stepStateText(step: OntologyBuildStep, build: Pick<OntologyBuild, 'status'>): string {
  switch (step.state) {
    case 'done':
      return 'Done';
    case 'running':
      return countText(step) ?? 'Working';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
    default:
      return build.status === 'running' ? 'Waiting' : 'Not started';
  }
}

export const isBuildRunning = (build: OntologyBuild | null | undefined): build is OntologyBuild & { status: 'running' } => build?.status === 'running';

/** Something is being built: the screen asks the API again until this is false. */
export function isOntologyBuilding(ontology: Pick<Ontology, 'status' | 'build'>): boolean {
  // Once it is being deleted its last build says nothing any more.
  return ontology.status !== 'deleting' && (ontology.status === 'creating' || isBuildRunning(ontology.build));
}

const RUNNING_STATUS: Record<OntologyBuild['kind'], string> = { create: 'creating', rebuild: 'rebuilding', retry: 'retrying' };

/** The Rebuild button: what runs, or what was just asked for (`starting`) while the API has not answered. */
export function rebuildLabel(build: OntologyBuild | null | undefined, starting: 'rebuild' | 'retry' | null): string {
  const kind = isBuildRunning(build) ? build.kind : starting;
  if (kind === null) return 'Rebuild';
  return kind === 'retry' ? 'Retrying…' : 'Rebuilding…';
}

/** A rebuild or a retry ended well. */
export const buildDoneText = (build: Pick<OntologyBuild, 'kind'> | null | undefined): string =>
  build?.kind === 'retry' ? 'The build is complete' : 'Ontology rebuilt';

/** The status to show: the ontology's own, or what its build adds to it ("Rebuilding", "Retrying", "Partial"). */
export function ontologyDisplayStatus(ontology: Pick<Ontology, 'status' | 'build'>): string {
  const { status, build } = ontology;
  if (isBuildRunning(build)) return RUNNING_STATUS[build.kind];
  return status === 'ready' && build?.status === 'partial' ? 'partial' : status;
}

/** Why an ontology cannot be deleted now; null when it can. */
export const deleteBlockedReason = (ontology: Pick<Ontology, 'status' | 'build'>): string | null =>
  isOntologyBuilding(ontology) ? 'You can delete it when the build ends' : null;

/** A build that ended well but skipped search by meaning: nothing is broken, and nothing is hidden. */
export function skippedSearchText(build: OntologyBuild | null | undefined): string | null {
  const skipped = build?.status === 'completed' && build.steps.some((s) => s.state === 'skipped' && s.errorCode === 'no_embedding_provider');
  return skipped
    ? 'Ready without search by meaning: no embedding provider is set up. Questions and searches match words only. Ask your administrator to add one, then rebuild.'
    : null;
}

/** After "Connection lost." while a build is followed. */
export const BUILD_CONNECTION_LOST = `This does not stop the build. ${CATCHES_UP}`;

export const NO_GRAPH = { title: 'No graph was built', body: 'The message above says why and what to do next.' };

const failedSteps = (build: OntologyBuild) => build.steps.filter((s) => s.state === 'failed');

/** The build ended at the daily AI budget of the person who started it (#998). */
export const stoppedAtBudget = (build: OntologyBuild | null | undefined): boolean =>
  Boolean(build) && !isBuildRunning(build) && failedSteps(build as OntologyBuild).some((s) => isBudgetStop(s.errorCode));

/** The number of the step the build is at, or stopped at; counted from 1. */
export function currentStepNumber(build: OntologyBuild): number {
  const failed = build.status === 'running' ? -1 : build.steps.findIndex((s) => s.state === 'failed');
  return failed >= 0 ? failed + 1 : Math.min(Math.max(build.stepIndex, 1), build.stepCount);
}

/** "Step 2 of 5". */
export const stepOfText = (build: OntologyBuild): string => `Step ${currentStepNumber(build)} of ${build.stepCount}`;

export function currentStepTitle(build: OntologyBuild): string {
  const step = build.steps[currentStepNumber(build) - 1];
  return step ? stepTitle(step.key, build) : '';
}

/** "business concepts are not connected": what a partial build lacks. */
function missingText(build: OntologyBuild): string {
  return failedSteps(build).map((s) => STEP_MISSING[s.key]).join(' and ') || 'the build did not finish';
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const RUNNING_TITLE: Record<OntologyBuild['kind'], string> = {
  create: 'Building the ontology',
  rebuild: 'Rebuilding from the semantic model',
  retry: 'Trying the build again',
};

export function cardTitle(build: OntologyBuild): string {
  if (build.status === 'failed') return `The build stopped at step ${currentStepNumber(build)}`;
  if (build.status === 'partial') return `Ready, but ${missingText(build)}`;
  return RUNNING_TITLE[build.kind];
}

/** The sentence under the title of a build that failed or lost a part. */
export function outcomeText(build: OntologyBuild): string {
  const failed = failedSteps(build);
  const atBudget = stoppedAtBudget(build);
  if (build.status === 'failed') return `${atBudget ? BUDGET_STOP_STATUS : errorText(failed[0]?.errorCode)} Your semantic model is unchanged.`;
  if (failed.length === 0) return GENERAL_ERROR;
  const consequences = [...new Set(failed.map((s) => STEP_CONSEQUENCE[s.key]))].join(' ');
  if (failed.some((s) => s.key === 'load_graph')) return atBudget ? `${BUDGET_STOP_STATUS} ${consequences}` : consequences;
  return atBudget ? `${BUDGET_STOP_STATUS} The graph works. ${consequences}` : `The graph works and you can ask questions. ${consequences}`;
}

/** One line for the list; null when the build has nothing to say. */
export function listLine(build: OntologyBuild): string | null {
  switch (build.status) {
    case 'running':
      return `${stepOfText(build)} · ${currentStepTitle(build)}`;
    case 'partial':
      return capitalize(missingText(build));
    case 'failed':
      return `Stopped at step ${currentStepNumber(build)} of ${build.stepCount}`;
    default:
      return null;
  }
}

/** Under the steps while a build runs. `opensWhenDone`: the page shows nothing else until it ends. */
export function footerText(kind: OntologyBuild['kind'], opensWhenDone: boolean): string {
  const rest = [
    'You can leave this page: the build continues.',
    kind === 'rebuild' && 'Chats and preferences are kept. Questions asked while it rebuilds may fail.',
    opensWhenDone && `The graph, glossary and Data Agent open ${kind === 'rebuild' ? 'again ' : ''}when all five steps are done.`,
    // A retry of steps 2 to 5 leaves the ontology ready.
    kind === 'retry' && !opensWhenDone && 'You can use the ontology and ask questions meanwhile.',
  ];
  return rest.filter(Boolean).join(' ');
}

/** The step a retry starts from, counted from 1; null when no step failed. */
export function retryStepNumber(build: OntologyBuild | null | undefined): number | null {
  if (!build || isBuildRunning(build)) return null;
  const index = build.steps.findIndex((s) => s.state === 'failed');
  return index >= 0 ? index + 1 : null;
}

/** What the end of a rebuild reported; null when nothing needs attention. Any part of the report can be absent. */
export function rebuildReport(build: OntologyBuild | null | undefined): { disabledQueries: number; uncheckedQueries: number; conceptGaps: string[]; heldBack: number } | null {
  if (!build || isBuildRunning(build)) return null;
  const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const disabledQueries = list(build.report?.verifiedQueries?.disabled).length;
  const uncheckedQueries = list(build.report?.verifiedQueries?.notChecked).length;
  const conceptGaps = list(build.report?.concepts?.gaps).filter((n): n is string => typeof n === 'string');
  const heldBack = Number(build.report?.relationships?.heldBack) || 0;
  return disabledQueries + uncheckedQueries + conceptGaps.length + heldBack > 0 ? { disabledQueries, uncheckedQueries, conceptGaps, heldBack } : null;
}

export const disabledQueriesText = (n: number): string =>
  `${formatCount(n)} verified ${n === 1 ? 'query no longer runs and was' : 'queries no longer run and were'} disabled.`;

/** Still active, but a rebuild could not check them (#648). */
export const uncheckedQueriesText = (n: number): string =>
  n === 1
    ? '1 verified query was not checked, because its SQL does not tell which connection it reads. Validate it in Verified queries.'
    : `${formatCount(n)} verified queries were not checked, because their SQL does not tell which connection it reads. Validate them in Verified queries.`;

/** Relationships whose check could not tell (#1345): in the model and the graph, not in answers. */
export const heldBackText = (n: number): string =>
  n === 1
    ? '1 relationship is not used in answers, because its check could not tell whether the join is right. Accept it in the semantic model to use it.'
    : `${formatCount(n)} relationships are not used in answers, because their checks could not tell whether the joins are right. Accept them in the semantic model to use them.`;

/** "Business concepts point to a table or field that the semantic model no longer has: Order, Invoice, Store and 2 more." */
export function conceptGapsText(names: string[]): string {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  const list = more > 0 ? `${shown.join(', ')} and ${formatCount(more)} more` : shown.join(', ').replace(/, ([^,]*)$/, ' and $1');
  return `${names.length === 1 ? 'A business concept points' : 'Business concepts point'} to a table or field that the semantic model no longer has: ${list}.`;
}

/** Why a rebuild or a retry did not start. `conflict`: the page is out of date and should ask the API again. */
export function buildStartError(err: unknown): { message: string; conflict: boolean } {
  const { code, status } = (err ?? {}) as { code?: unknown; status?: unknown };
  if (code === 'NOTHING_TO_RETRY') return { message: 'Nothing is left to retry: no step of the last build failed.', conflict: true };
  if (hasErrorCode(err, ONTOLOGY_DELETING)) return { message: 'This ontology is being deleted.', conflict: true };
  if (code === 'ONTOLOGY_BUILDING' || status === 409) return { message: 'A build of this ontology is already running.', conflict: true };
  return { message: err instanceof Error && err.message ? err.message : 'The build could not be started', conflict: false };
}
