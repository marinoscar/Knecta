// Every word about deleting an ontology (#750, #751): the confirmation's lines,
// the steps, the reasons it stopped, and the message at the end.
import { ONTOLOGY_DELETING, hasErrorCode, hasErrorStatus } from '../../../services/errorCodes';
import type { Ontology, OntologyDeletion, OntologyDeletionErrorCode, OntologyDeletionPreview, OntologyDeletionStepKey } from '../../../types';
import type { JobProgressStep } from '../../../types/jobProgress';
import { CATCHES_UP } from '../../../ui';
import { formatCount } from '../build/buildText';
import { formatDayMonth, formatTime } from '../../../ui/time';
import { zonedDateKey } from '../../../ui/timeZone';

// ─── State ───────────────────────────────────────────────────────────────────

export const isOntologyDeleting = (ontology: Pick<Ontology, 'status'>): boolean => ontology.status === 'deleting';

/** A deletion that stopped waits for a person; any other one, also with no recorded progress, is under way. */
export const isDeletionRunning = (ontology: Pick<Ontology, 'status' | 'deletion'>): boolean =>
  isOntologyDeleting(ontology) && ontology.deletion?.status !== 'stopped';

/** Waits for a person to continue it, who may be someone else than the one looking at it. */
export const isDeletionStopped = (ontology: Pick<Ontology, 'status' | 'deletion'>): boolean =>
  isOntologyDeleting(ontology) && !isDeletionRunning(ontology);

/** The chip: "Deleting" or "Deletion stopped". */
export const deletionDisplayStatus = (ontology: { deletion?: { status: string } | null }): string => (ontology.deletion?.status === 'stopped' ? 'deletion_stopped' : 'deleting');

// ─── Steps ───────────────────────────────────────────────────────────────────

const STEP: Record<OntologyDeletionStepKey, { title: string; detail: string }> = {
  take_out_of_use: { title: 'Take it out of use', detail: 'New questions, chats and connected AI apps can no longer reach it' },
  delete_graph: { title: 'Delete the data graph', detail: 'Tables, fields, relationships and metrics' },
  delete_glossary: { title: 'Delete the business glossary', detail: 'Concepts, their relationships and their links to data' },
  delete_chats: { title: 'Delete chats', detail: 'With their answers, shared links and feedback' },
  delete_rest: { title: 'Delete what is left', detail: 'Verified queries, values kept for search and check-up history' },
};

export const deletionStepTitle = (key: OntologyDeletionStepKey): string => STEP[key]?.title ?? 'Delete';
export const deletionStepDetail = (key: OntologyDeletionStepKey): string => STEP[key]?.detail ?? '';

/** "8,412 of 14,380"; null for a step with nothing counted. */
export const deletionCountText = (step: Pick<JobProgressStep, 'done' | 'total'>): string | null =>
  step.total !== null && step.total > 0 ? `${formatCount(step.done ?? 0)} of ${formatCount(step.total)}` : null;

export function deletionStepStateText(step: Pick<JobProgressStep, 'state' | 'done' | 'total'>): string {
  const count = deletionCountText(step);
  switch (step.state) {
    case 'done':
      return 'Done';
    case 'running':
      return count ?? 'Working';
    case 'failed':
      return count ? `Stopped at ${count}` : 'Stopped';
    default:
      return 'Waiting';
  }
}

/** "Step 2 of 5". */
export const deletionStepOf = (deletion: Pick<OntologyDeletion, 'stepIndex' | 'stepCount'>): string => `Step ${deletion.stepIndex} of ${deletion.stepCount}`;

export function currentDeletionStep(deletion: Pick<OntologyDeletion, 'stepIndex' | 'steps'>): string {
  const step = deletion.steps[deletion.stepIndex - 1];
  return step ? deletionStepTitle(step.key) : '';
}

/** One line for the list: "Step 3 of 5 · Delete the business glossary". */
export function deletionListLine(deletion: OntologyDeletion): string {
  const line = `${deletionStepOf(deletion)} · ${currentDeletionStep(deletion)}`;
  return deletion.status === 'stopped' ? `Stopped at ${line.charAt(0).toLowerCase()}${line.slice(1)}` : line;
}

const ERROR_SENTENCE: Record<OntologyDeletionErrorCode, string> = {
  graph_unavailable: 'The graph database did not answer after 3 tries. Try again in a few minutes.',
  database_error: 'The database did not answer as expected after 3 tries. Try again in a few minutes.',
  internal: 'Something went wrong on the server. Try again, and tell your administrator if it happens again.',
};

/** Why the deletion stopped, in plain words; an unknown code gets the general sentence, never the code. */
export const deletionErrorText = (code: string | null | undefined): string =>
  code && Object.prototype.hasOwnProperty.call(ERROR_SENTENCE, code) ? ERROR_SENTENCE[code as OntologyDeletionErrorCode] : ERROR_SENTENCE.internal;

/** How often a page asks again while all it shows is a deletion that stopped: another person may continue it. */
export const STOPPED_DELETION_POLL_MS = 15_000;

export const DELETION_TEXT = {
  /** After "Connection lost." while a deletion is followed. */
  connectionLost: `This does not stop the deletion. ${CATCHES_UP}`,
  stoppedConnectionLost: CATCHES_UP,
  title: 'Deleting this ontology',
  stoppedTitle: 'The deletion stopped before the end',
  footer:
    'You can leave this page or close the browser: the deletion continues, even if Knecta restarts. It cannot be stopped or undone. The ontology leaves the list when all five steps are done.',
  phoneFooter: 'You can leave this page: the deletion continues, even if Knecta restarts. It cannot be stopped or undone.',
  stoppedFooter: 'What was removed cannot be brought back, so this ontology cannot be used again. Continue picks up from where it stopped.',
  askSomeone: 'What was removed cannot be brought back, so this ontology cannot be used again. Ask someone who can delete ontologies to continue it.',
};

/** "Started by María López at 10:42", with the day when it was not today. */
export function startedText(deletion: Pick<OntologyDeletion, 'startedAt' | 'startedBy'>, now: Date = new Date()): string {
  const at = new Date(deletion.startedAt);
  const by = deletion.startedBy?.displayName ? ` by ${deletion.startedBy.displayName}` : '';
  if (Number.isNaN(at.getTime())) return `Started${by}`;
  const day = zonedDateKey(at) === zonedDateKey(now) ? '' : ` on ${formatDayMonth(at, now)}`;
  return `Started${by}${day} at ${formatTime(at)}`;
}

/** The end, for the person who was looking. `withModel` is false when one of them had no semantic model to keep. */
export const deletedText = (names: string[], withModel = true): string =>
  !withModel
    ? `${names.map((n) => `“${n}”`).join(', ')} ${names.length === 1 ? 'was' : 'were'} deleted.`
    : names.length === 1 ? `“${names[0]}” was deleted. Its semantic model is still there.` : `${names.map((n) => `“${n}”`).join(', ')} were deleted. Their semantic models are still there.`;

// ─── Refusals ────────────────────────────────────────────────────────────────

/** Why a deletion did not start. `outOfDate`: the page should ask the API again. */
export function deleteStartError(err: unknown): { message: string; outOfDate: boolean } {
  if (hasErrorCode(err, 'ONTOLOGY_BUILDING')) return { message: 'A build of this ontology is running. You can delete it when the build ends.', outOfDate: true };
  if (hasErrorCode(err, ONTOLOGY_DELETING)) return { message: 'This ontology is already being deleted.', outOfDate: true };
  if (hasErrorStatus(err, 404)) return { message: 'This ontology was already deleted.', outOfDate: true };
  return { message: err instanceof Error && err.message ? err.message : 'Failed to delete the ontology', outOfDate: hasErrorStatus(err, 409) };
}

// ─── The confirmation ────────────────────────────────────────────────────────

/** One line of "Deleted for good": the number stands in its own column. */
export interface DeletionLine {
  key: 'chats' | 'concepts' | 'queries' | 'graph' | 'checkups';
  /** Null when it could not be counted. */
  count: number | null;
  text: string;
  detail?: string;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

const QUERIES_DETAIL = 'The approved examples the Data Agent learns from';
const CHECKUPS_DETAIL = 'The Ontology Doctor history, and the values kept for search';

/** The same things without numbers, when they could not be counted. */
export const UNCOUNTED_LINES: DeletionLine[] = [
  { key: 'chats', count: null, text: 'Chats of everyone who used it', detail: 'With their answers and feedback. Their shared links stop working.' },
  { key: 'concepts', count: null, text: 'Business concepts', detail: 'Also those added or reviewed by people' },
  { key: 'queries', count: null, text: 'Verified queries', detail: QUERIES_DETAIL },
  { key: 'graph', count: null, text: 'The data graph', detail: 'Tables, fields, relationships and metrics' },
  { key: 'checkups', count: null, text: 'Check-ups', detail: CHECKUPS_DETAIL },
];

function chatsLine({ count, people, yours, activeShares }: OntologyDeletionPreview['chats']): DeletionLine | null {
  if (count === 0) return null;
  const whose = yours === count ? plural(count, ', yours', ', all yours') : ` of ${formatCount(people)} ${plural(people, 'person', 'people')}`;
  const shares = activeShares > 0 ? ` ${formatCount(activeShares)} shared ${plural(activeShares, 'link stops', 'links stop')} working.` : '';
  return { key: 'chats', count, text: `${plural(count, 'chat', 'chats')}${whose}`, detail: `With ${plural(count, 'its', 'their')} answers and feedback.${shares}` };
}

/** "tables, 13,640 fields and 10 metrics in the data graph" beside its first number. */
function graphLine(graph: OntologyDeletionPreview['graph']): DeletionLine | null {
  if (!graph) return { key: 'graph', count: null, text: 'The data graph', detail: 'Its size could not be read' };
  const parts = (
    [
      [graph.datasets, 'table', 'tables'],
      [graph.fields, 'field', 'fields'],
      [graph.metrics, 'metric', 'metrics'],
    ] as const
  ).filter(([n]) => n > 0);
  if (parts.length === 0) return null;
  const words = parts.map(([n, one, many], i) => `${i === 0 ? '' : `${formatCount(n)} `}${plural(n, one, many)}`);
  const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}` : words[0];
  return { key: 'graph', count: parts[0][0], text: `${list} in the data graph` };
}

/** What goes for good, in order; something there is none of is left out. */
export function deletionLines(preview: OntologyDeletionPreview): DeletionLine[] {
  const { concepts, verifiedQueries, checkups } = preview;
  return [
    chatsLine(preview.chats),
    concepts.count > 0
      ? {
          key: 'concepts' as const,
          count: concepts.count,
          text: plural(concepts.count, 'business concept', 'business concepts'),
          detail: concepts.byPeople > 0 ? `${formatCount(concepts.byPeople)} added or reviewed by people` : undefined,
        }
      : null,
    verifiedQueries > 0 ? { key: 'queries' as const, count: verifiedQueries, text: plural(verifiedQueries, 'verified query', 'verified queries'), detail: QUERIES_DETAIL } : null,
    graphLine(preview.graph),
    checkups > 0 ? { key: 'checkups' as const, count: checkups, text: plural(checkups, 'check-up', 'check-ups'), detail: CHECKUPS_DETAIL } : null,
  ].filter((line): line is DeletionLine => line !== null);
}

/** Above this many tables a deletion can take minutes. */
export const LARGE_GRAPH_TABLES = 500;

/** The sentence under the title. `preview`: undefined while it loads, null when it could not be loaded. */
export function deletionIntro(preview: OntologyDeletionPreview | null | undefined): string {
  const others = preview ? preview.chats.count > preview.chats.yours : false;
  const slow = preview !== undefined && (!preview?.graph || preview.graph.datasets > LARGE_GRAPH_TABLES);
  return [
    others ? 'This cannot be undone, and it affects other people.' : 'This cannot be undone.',
    slow ? 'It runs in the background and can take several minutes.' : 'It runs in the background.',
  ].join(' ');
}
