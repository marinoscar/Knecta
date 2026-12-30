/**
 * What a restore can be of, and what its preview says, in plain words (#1175).
 * Pure: codes, names and counts in, sentences out. A code this file does not
 * know falls back to the API's own message, so nothing is left out.
 */
import type {
  ChangedField,
  DependentEffect,
  HistoryElement,
  HistoryElementState,
  HistoryKind,
  HistoryLayer,
  HistoryTimeline,
  HistoryTimelineEntry,
  HistoryVersionDetail,
  RestoreChange,
  RestoreCheck,
  RestoreImpact,
  RestoreRefusal,
  RestoreWarning,
} from '../../services/changeHistory';
import { ApiError, gotNoAnswer } from '../../services/http';
import { HISTORY_ELEMENT_NOT_FOUND, HISTORY_UNREADABLE, HISTORY_VERSION_NOT_FOUND, hasErrorCode, isTooManyRequests } from '../../services/errorCodes';
import { reasonSentence } from '../semantic-models/review/reasonSentences';
import { SUBJECT_NOUN, joined, kindNoun, num } from './versionSentence';

const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
const NAMED = 5;
/** "a, b and c"; the rest are counted. */
export function nameList(all: readonly string[], limit = NAMED): string {
  const shown = all.slice(0, limit);
  return joined(all.length > limit ? [...shown, `${num(all.length - limit)} more`] : shown).join('');
}
/** A code without a sentence of its own, with what the API says about it. */
const unknownText = (code: string, message: string) => (message.trim() ? sentence(message) : `Knecta says no more about it than its code, ${code}.`);
const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

// ------------------------------------------------------------------ what can be restored

const WHOLE_PARTS: Partial<Record<HistoryKind, string>> = {
  model: 'the model properties',
  domains: 'the domains',
  context: 'the whole generation context',
  root: 'the ontology properties',
};
/** "this metric", or the part that comes back as a whole. */
export const restoredThing = (kind: HistoryKind) => WHOLE_PARTS[kind] ?? `this ${kindNoun(kind)}`;
export const hasOwnName = (kind: HistoryKind) => WHOLE_PARTS[kind] === undefined;
/** "Metric net_revenue" or "The domains". */
export function restoredName({ kind, key }: { kind: HistoryKind; key: string }): string {
  const words = hasOwnName(kind) ? `${kindNoun(kind)} ${key}` : restoredThing(kind);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** An element that was in the model or layer: a rejected one has no fragment. */
const wasThere = (state: HistoryElementState | null) => state !== null && state.fragment !== null;

/** A restore brings back content; these follow from it. */
const STATUS_FIELDS: readonly ChangedField[] = ['review_status', 'check_status'];

export interface RestoreChoice {
  version: number;
  side: 'before' | 'after';
}

/**
 * The versions the page of one version can bring an element back from: the two it shows, without one where it was not there and without how it is now.
 * The state before is that of `previousVersion` only when no version between was removed by age.
 */
export function restoreChoices({ before, after, fields }: HistoryElement, { version, previousVersion, current }: Pick<HistoryVersionDetail, 'version' | 'previousVersion' | 'current'>): RestoreChoice[] {
  const sameContent = wasThere(before) && wasThere(after) && fields.every((f) => STATUS_FIELDS.includes(f));
  return [
    ...(wasThere(before) && previousVersion === version - 1 && !sameContent ? [{ version: previousVersion, side: 'before' as const }] : []),
    ...(wasThere(after) && !current ? [{ version, side: 'after' as const }] : []),
  ];
}

/** Whether "Restore this one" is offered on an entry of an element's history: not for how it is now, nor where it was not there. */
export function canRestoreEntry(entry: HistoryTimelineEntry, { items, page, omittedVersions }: HistoryTimeline): boolean {
  const newest = page === 1 && entry === items[0];
  const isNow = newest && !omittedVersions.some((v) => v > entry.version);
  return !isNow && wasThere(entry.after);
}

/**
 * Whether a restored element can go back to how it was before: the API
 * restores nothing from a version where the element was not there. Then the
 * way back is another one: `insteadOfUndo`.
 */
export function canUndo(changes: readonly RestoreChange[], lineageId: string): boolean {
  const own = changes.find((c) => c.lineageId === lineageId);
  if (!own) return false;
  // The context comes back as a whole: one part of the older one is enough
  if (own.kind === 'context') return changes.some((c) => c.before !== null);
  return own.before !== null && (own.before.fragment !== null || !wasThere(own.after));
}

/** The kinds a person can reject in the review of a model. */
const REVIEWED: readonly HistoryKind[] = ['dataset', 'field', 'relationship', 'metric'];

/**
 * How a person takes an element away in the web app, to follow "To take it out again,". The web has no
 * action that deletes a concept or its mapping: the whole layer goes back to `without`, a version that lacks it.
 */
function takeAway(kind: HistoryKind | null, layer: HistoryLayer, without: number): string {
  if (kind === 'context') return 'clear it in the model';
  if (kind !== null && REVIEWED.includes(kind)) return 'reject it';
  if (kind === 'concept_relationship') return 'remove it in the YAML of its concept. If the mapping of that concept links it to data, remove the link first';
  return `restore the whole ${SUBJECT_NOUN[layer]} to version ${without}, on the page of that version`;
}

/** What to do in place of an undo of the restore that made `version`. */
export function insteadOfUndo(kind: HistoryKind, layer: HistoryLayer, version: number): string {
  const back = `To take it out again, ${takeAway(kind, layer, version - 1)}.`;
  if (kind === 'context') return `There was no generation context before. ${back}`;
  return `The ${kindNoun(kind)} was not ${layer === 'model' ? 'in the model' : 'there'} before, so there is no earlier state to go back to. ${back}`;
}

// ------------------------------------------------------------------ refusals and errors

export interface RestoreOf {
  layer: HistoryLayer;
  /** The kind of the element; null for a whole restore. */
  kind: HistoryKind | null;
  version: number;
}

function problemsText(details: Record<string, unknown>): string {
  const messages = (Array.isArray(details.problems) ? details.problems : []).flatMap((p: unknown) => {
    const message = typeof p === 'string' ? p : (p as { message?: unknown } | null)?.message;
    return typeof message === 'string' ? [sentence(message)] : [];
  });
  const more = messages.length - 3;
  return [...messages.slice(0, 3), ...(more > 0 ? [`${num(more)} more ${more === 1 ? 'problem' : 'problems'}.`] : [])].join(' ');
}

/** Why it cannot be restored, and what to do about it. */
export function refusalText({ code, message, details = {} }: RestoreRefusal, { layer, kind, version }: RestoreOf): string {
  const subject = SUBJECT_NOUN[layer];
  const missing = nameList(names(details.missing));
  switch (code) {
    case 'RESTORE_PARENT_MISSING':
      return `The table it belongs to${missing && `, ${missing},`} is not in the model now. Restore the table first.`;
    case 'RESTORE_REFERENCE_MISSING':
      return `In version ${version} it uses ${missing ? `${missing}, which` : 'something that'} the ${subject} does not have now. Restore that first.`;
    case 'RESTORE_COLUMN_MISSING':
      return missing ? `The data source no longer has what it reads: ${missing}.` : 'The data source no longer has the table it reads.';
    case 'RESTORE_NAME_TAKEN': {
      if (details.pointer === '/source') return `The table ${String(details.key)} already reads this table of the database or query.`;
      const name = details.key ?? details.name;
      return typeof name === 'string' ? `Another ${kindNoun((details.kind as HistoryKind | undefined) ?? kind ?? 'concept')} is named ${name} now. Rename that one first.` : sentence(message);
    }
    case 'RESTORE_SOURCE_MISSING':
      return `The model no longer has the connection that ${typeof details.dataset === 'string' ? `the table ${details.dataset}` : 'the table'} reads.`;
    case 'RESTORE_INVALID':
      return `The ${subject} would not be valid after it. ${problemsText(details)}`.trim();
    case 'RESTORE_ELEMENT_ABSENT':
      return `It was not ${layer === 'model' ? 'in the model' : 'there'} in version ${version}. To take it ${layer === 'model' ? 'out of the model' : 'away'}, ${takeAway(kind, layer, version)}.`;
    case 'RESTORE_NOTHING_TO_CHANGE':
      return kind === null ? `The ${subject} is already as it was in version ${version}.` : `It is already as it was in version ${version}.`;
    case HISTORY_UNREADABLE:
      return `Version ${version} cannot be read back exactly, so nothing is restored from it. What is stored does not match what was recorded.`;
    case 'QUERY_DATASETS_DISABLED':
      return 'Tables from a query are switched off in the settings.';
    case 'QUERY_NOT_READ_ONLY':
      return 'The query of the table does more than read, so it is not allowed.';
    case 'QUERY_TABLE_NOT_FOUND':
      return 'The query of the table reads a table of the database that the data source does not have now.';
    case 'QUERY_TOO_LONG':
      return 'The query of the table is longer than the settings allow.';
    case 'QUERY_FAILS':
      return 'The query of the table does not run on the data source now.';
    case 'PRIMARY_KEY_REQUIRED':
      return 'The table comes from a query and had no primary key, which it needs now.';
    case 'CONNECTION_ACCESS_REQUIRED':
      return 'It changes more than texts, and you have no access to a connection it reads.';
    case 'ONTOLOGY_BUILDING':
      return 'The ontology is being built. Try again when the build has ended.';
    case 'ONTOLOGY_DELETING':
      return 'The ontology is being deleted.';
    case 'RUN_IN_PROGRESS':
      return 'A generation run is changing this model. Try again when it has ended.';
    default:
      return unknownText(code, message);
  }
}

const REFUSALS: readonly string[] = [
  'RESTORE_PARENT_MISSING', 'RESTORE_REFERENCE_MISSING', 'RESTORE_COLUMN_MISSING', 'RESTORE_NAME_TAKEN', 'RESTORE_SOURCE_MISSING', 'RESTORE_INVALID', 'RESTORE_ELEMENT_ABSENT',
  'RESTORE_NOTHING_TO_CHANGE', HISTORY_UNREADABLE, 'QUERY_DATASETS_DISABLED', 'QUERY_NOT_READ_ONLY', 'QUERY_TABLE_NOT_FOUND', 'QUERY_TOO_LONG', 'QUERY_FAILS', 'PRIMARY_KEY_REQUIRED',
  'ONTOLOGY_BUILDING', 'ONTOLOGY_DELETING', 'RUN_IN_PROGRESS', 'CONNECTION_ACCESS_REQUIRED',
];
/** The restore itself answers a refusal as an error; null for any other error. */
export function refusalOfError(err: unknown): RestoreRefusal | null {
  if (!(err instanceof ApiError) || !err.code || !REFUSALS.includes(err.code)) return null;
  return { code: err.code, message: err.message, details: (err.details as Record<string, unknown> | undefined) ?? {} };
}

/** Why there is no preview, or no restore. `restoring`: the restore was sent. */
export function restoreErrorText(err: unknown, restoring: boolean): string {
  if (isTooManyRequests(err)) {
    const wait = ((err as ApiError).details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
    return `Too many previews and restores in a short time. ${typeof wait === 'number' ? `Try again in ${num(wait)} ${wait === 1 ? 'second' : 'seconds'}.` : 'Try again in a minute.'}`;
  }
  if (hasErrorCode(err, HISTORY_VERSION_NOT_FOUND)) return 'That version is not in the history any more, so nothing can be restored from it.';
  if (hasErrorCode(err, HISTORY_ELEMENT_NOT_FOUND)) return 'No version in the history has this element any more.';
  if (restoring && gotNoAnswer(err)) return 'No answer came, so it is not known whether it was restored. Look again: the preview shows how it is now.';
  const message = err instanceof Error && err.message ? sentence(err.message) : restoring ? 'The restore failed.' : 'The preview could not be made.';
  return restoring ? `${message} Nothing was restored.` : message;
}

// ------------------------------------------------------------------ what else it touches

export type TouchTone = 'success' | 'warning' | 'error' | 'info' | 'default';
export interface Touch {
  key: string;
  tone: TouchTone;
  chip: string;
  title: string;
  text: string;
}

const CHECKED: Record<RestoreCheck['type'], string> = { relationship_proof: 'join', metric_dry_run: 'formula', dataset_query: 'query', catalog: 'columns' };

function checkTouch({ type, status, reasonCode }: RestoreCheck, version: number, kind: HistoryKind): Touch {
  const what = CHECKED[type];
  const plural = type === 'catalog';
  const title = `The ${what} of version ${version}`;
  const reason = reasonCode === 'computed_field' ? 'A calculated field has no column of its own to look for.' : (reasonSentence(reasonCode) ?? '');
  const say = (chip: string, tone: TouchTone, text: string): Touch => ({ key: 'check', chip, tone, title, text });
  switch (status) {
    case 'passed':
      return say('Checked', 'success', `Knecta checked ${plural ? 'them' : 'it'} on the data source just now, and ${plural ? 'they are there' : 'it passed'}.`);
    case 'failed':
      return say(
        'Check failed',
        'error',
        [reason, kind === 'metric' || kind === 'relationship' ? `The ${kindNoun(kind)} comes back as "Needs review", not as accepted.` : 'You can still restore it.'].filter(Boolean).join(' '),
      );
    case 'inconclusive':
      return say('Not known', 'warning', ['The check could not finish, so nobody knows whether it works today.', reason].filter(Boolean).join(' '));
    default:
      return say('Not checked', 'default', [`${plural ? 'They were' : 'It was'} not checked on the data source.`, reason].filter(Boolean).join(' '));
  }
}

const EFFECT: Record<DependentEffect, { tone: TouchTone; chip: string; text: string }> = {
  restored: { tone: 'success', chip: 'Comes back', text: 'Comes back with it.' },
  rewritten: { tone: 'info', chip: 'Follows', text: 'Changes to the name it gets.' },
  reference_rewritten: { tone: 'info', chip: 'Follows', text: 'Changes to the name it gets.' },
  check_reset: { tone: 'default', chip: 'Not checked', text: 'Its check goes back to "Not checked", because it depends on this one. Check it again after the restore.' },
  needs_edit: { tone: 'warning', chip: 'Needs an edit', text: 'Its formula names this one, and Knecta could not change it safely. Look at it after the restore.' },
};
const EFFECTS = ['needs_edit', 'restored', 'rewritten', 'reference_rewritten', 'check_reset'] as const satisfies readonly DependentEffect[];

const WARNING_CHIP: Record<string, string> = {
  DATASET_GONE: 'Left out',
  RELATIONSHIP_NOT_RESTORED: 'Not restored',
  MAPPING_TARGET_MISSING: 'No data',
  LINK_MAPPING_NOT_RESTORED: 'Not linked',
  VERSION_NOT_LISTED: 'Not known',
  CONNECTION_NOT_CHANGED: 'Stays',
};

/**
 * The relationship of a `LINK_MAPPING_NOT_RESTORED` as "Order.placed_by", and the concept whose mapping lacks its link.
 * The API names a relationship with its concept; one without it takes the concept of the details.
 */
function unlinked({ details = {} }: RestoreWarning): { name: string; concept: string } | null {
  const { relationship, concept } = details;
  if (typeof relationship !== 'string' || !relationship) return null;
  if (typeof concept === 'string' && concept && (relationship.startsWith(`${concept}.`) || !relationship.includes('.'))) {
    return { concept, name: relationship.includes('.') ? relationship : `${concept}.${relationship}` };
  }
  const dot = relationship.lastIndexOf('.');
  return dot > 0 ? { concept: relationship.slice(0, dot), name: relationship } : null;
}

/** What the notice after a restore says about such a relationship. */
export function unlinkedReminder(warning: RestoreWarning): string {
  const link = unlinked(warning);
  return link ? `The relationship ${link.name} came back without its link to data. Add the link in the mapping of ${link.concept}.` : unknownText(warning.code, warning.message);
}

function warningTouch({ code, message, details = {} }: RestoreWarning, index: number, version: number): Touch {
  const row = (title: string, text: string): Touch => ({ key: `${code} ${index}`, tone: 'warning', chip: WARNING_CHIP[code] ?? 'Note', title, text });
  switch (code) {
    case 'CHECK_NOT_RUN':
      return { ...row('Nothing is checked on the data source', `The check results are those of version ${version}. They can be out of date.`), chip: 'Not checked', tone: 'info' };
    case 'DATASET_GONE':
      return row(`The domain of ${String(details.dataset)}`, 'This table is not in the model now, so its domain does not come back.');
    case 'plain_aggregate':
      return row('A plain aggregate', reasonSentence('plain_aggregate_warning') ?? sentence(message));
    case 'rows_without_match':
      return row('Rows without a match', sentence(message));
    case 'MAPPING_TARGET_MISSING':
      return row(typeof details.concept === 'string' ? `The mapping of ${details.concept}` : 'Mappings of business concepts', sentence(message));
    case 'RELATIONSHIP_NOT_RESTORED':
      return row(typeof details.relationship === 'string' ? `The relationship ${details.relationship}` : 'A relationship', sentence(message));
    case 'LINK_MAPPING_NOT_RESTORED': {
      const link = unlinked({ code, message, details });
      return link
        ? row(`The relationship ${link.name}`, `The relationship comes back, but its link to data does not. Add the link in the mapping of ${link.concept} after the restore.`)
        : row('A relationship without its link to data', unknownText(code, message));
    }
    case 'CONNECTION_NOT_CHANGED':
      return { ...row('The connected semantic model', 'A restore does not change it: the ontology keeps the semantic model it has now.'), tone: 'info' };
    case 'VERSION_NOT_LISTED':
      return row('Versions that do not list their elements', sentence(message));
    default:
      return row('Good to know', unknownText(code, message));
  }
}

const plural = (n: number, one: string, many: string) => `${num(n)} ${n === 1 ? one : many}`;

/** The rows of "What else it touches". Nothing here says that a verified query is valid: a preview does not validate one. */
export function impactTouches(impact: RestoreImpact, of: RestoreOf): Touch[] {
  const { layer, kind, version } = of;
  const { check, dependents, verifiedQueries, concepts, ontologiesOutOfDate, warnings, hidden } = impact;
  const it = kind === null ? `the ${SUBJECT_NOUN[layer]}` : restoredThing(kind);
  const rows: Touch[] = [];

  if (check) rows.push(checkTouch(check, version, kind ?? 'metric'));
  for (const effect of EFFECTS) {
    const own = dependents.filter((d) => d.effect === effect);
    if (own.length === 0) continue;
    const kinds = new Set(own.map((d) => d.kind));
    const noun = kinds.size === 1 ? kindNoun(own[0].kind, own.length) : 'elements';
    rows.push({ key: effect, tone: EFFECT[effect].tone, chip: EFFECT[effect].chip, title: `${num(own.length)} other ${noun}: ${nameList(own.map((d) => d.key))}`, text: EFFECT[effect].text });
  }
  if (verifiedQueries.length > 0) {
    rows.push({
      key: 'queries',
      tone: 'warning',
      chip: plural(verifiedQueries.length, 'query', 'queries'),
      title: verifiedQueries.length === 1 ? 'A verified query uses it' : 'Verified queries use it',
      text: `A restore does not change or check them: ${nameList(verifiedQueries.map((q) => `"${q.question}"`), 3)}. They can be validated after the restore.`,
    });
  }
  const mapped = concepts.filter((c) => c.effect === 'mapping_affected');
  if (mapped.length > 0) {
    rows.push({
      key: 'mapped',
      tone: 'info',
      chip: plural(mapped.length, 'concept', 'concepts'),
      title: `${mapped.length === 1 ? 'A business concept maps' : 'Business concepts map'} to it: ${nameList(mapped.map((c) => c.name))}`,
      text: `${mapped.length === 1 ? 'The mapping stays' : 'The mappings stay'} as ${mapped.length === 1 ? 'it is and reads' : 'they are and read'} the restored version.`,
    });
  }
  const loose = concepts.filter((c) => c.effect === 'not_connected');
  if (loose.length > 0) {
    rows.push({
      key: 'loose',
      tone: 'warning',
      chip: 'No data',
      title: `${loose.length === 1 ? 'A concept' : 'Concepts'} without data: ${nameList(loose.map((c) => c.name))}`,
      text: `${loose.length === 1 ? 'Its mapping names' : 'Their mappings name'} data that the semantic model does not have.`,
    });
  }
  for (const { id, name, builtFromVersion } of ontologiesOutOfDate) {
    rows.push({
      key: `ontology ${id}`,
      tone: 'warning',
      chip: 'Rebuild',
      title: `Ontology "${name}" needs a rebuild`,
      text: `${builtFromVersion === null ? '' : `It was built from version ${builtFromVersion}. `}The Data Agent does not use ${it} as restored until the ontology is rebuilt.`,
    });
  }
  if (hidden) {
    // Ontologies of other people that this one has no access to: counts, no names
    const parts = [
      hidden.verifiedQueries > 0 && plural(hidden.verifiedQueries, 'verified query', 'verified queries'),
      hidden.concepts > 0 && plural(hidden.concepts, 'business concept', 'business concepts'),
      hidden.ontologiesOutOfDate > 0 && `${plural(hidden.ontologiesOutOfDate, 'ontology that needs', 'ontologies that need')} a rebuild`,
    ].filter((part): part is string => part !== false);
    if (parts.length > 0) {
      rows.push({ key: 'hidden', tone: 'default', chip: 'Not shown', title: 'More that you cannot see', text: `${sentence(joined(parts).join(''))} Their ontologies are not shared with you.` });
    }
  }
  warnings.forEach((w, i) => {
    // Said by the check, or by the concepts above
    if (check && (w.code === 'CHECK_FAILED' || w.code === 'CHECK_NOT_RUN')) return;
    if (loose.length > 0 && w.code === 'MAPPING_TARGET_MISSING') return;
    rows.push(warningTouch(w, i, version));
  });
  return rows;
}

const CHANGE_WORD: Record<RestoreChange['change'], string> = { added: 'comes back', removed: 'goes away', changed: 'changes back' };

/** "Field orders.channel comes back": what changes besides the element. */
export const otherChangeText = ({ kind, key, change }: RestoreChange): { kind: string; key: string; what: string } => ({ kind: kindNoun(kind), key, what: CHANGE_WORD[change] });
