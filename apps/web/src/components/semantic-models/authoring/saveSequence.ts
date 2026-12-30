/**
 * The save of an authoring editor (#618, section 3 of the design record):
 * write the element, run the check of each relationship or metric written so
 * its row holds the result, then accept when asked. Every step sends the
 * `modelVersion` of the answer before it.
 *
 * Only a failed write throws: nothing was stored then. After the write the
 * element IS stored, so a later failure is part of the outcome and its
 * message says what was saved and what was not done.
 */
import { gotNoAnswer } from '../../../services/http';
import { bulkElements, isStaleVersion, recheckElement, reviewElement, writeErrorMessage, type CheckStatus, type ModelElement } from '../../../services/semanticModelElements';

/** Most ids of one bulk accept. */
const BULK_LIMIT = 1000;

/** What a create or replace answered; `fields` and `relationships` for a new dataset only. */
export interface WrittenElements {
  modelVersion: number;
  element: ModelElement;
  fields?: ModelElement[];
  relationships?: ModelElement[];
  /**
   * Why nothing of this write may be accepted, after "It was not accepted: "
   * (the check the API ran when it stored a query dataset did not pass).
   */
  notAccepted?: string;
}

export type SaveStep = 'write' | 'check' | 'accept';

export interface SaveSequenceOptions {
  modelId: string;
  /** The version the draft is based on. */
  modelVersion: number;
  /** Create or replace. Leave out to only check and accept `element` as it is stored. */
  write?: (modelVersion: number) => Promise<WrittenElements>;
  /** The stored element, when there is no write. */
  element?: ModelElement;
  /** "Save and accept". */
  accept: boolean;
  /** Only texts were written, without access to the connection: the check keeps its result and is not run. */
  skipCheck?: boolean;
  /**
   * The ids to accept, given the elements after their check. Default: the
   * element, plus a new dataset's fields and those relationships whose check
   * passed; a relationship or metric only when its own check passed.
   */
  acceptIds?: (written: WrittenElements) => string[];
  onStep?: (step: SaveStep) => void;
}

export interface SaveOutcome {
  /** Something was stored by this save (false when only an acceptance was asked for). */
  stored: boolean;
  accepted: boolean;
  /** Every step asked for was done. False: `message` says what was not. */
  complete: boolean;
  message: string;
  modelVersion: number;
  element: ModelElement;
  written: WrittenElements;
}

const isChecked = (e: ModelElement) => e.kind === 'relationship' || e.kind === 'metric';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** Why an acceptance was held back, by the check it got. */
const NOT_ACCEPTED: Record<Exclude<CheckStatus, 'passed'>, string> = {
  failed: 'its check failed when it ran again',
  inconclusive: 'its check could not be finished when it ran again',
  not_checked: 'its check has no result',
};

/** Why a step after the write did not run, without the words "nothing was saved". */
function stepError(err: unknown): string {
  if (isStaleVersion(err)) return 'someone else changed the model in the meantime';
  if (gotNoAnswer(err)) return 'the server did not answer';
  return writeErrorMessage(err).replace(/\.$/, '');
}

function defaultAcceptIds(w: WrittenElements): string[] {
  const passed = (e: ModelElement) => !isChecked(e) || e.checkStatus === 'passed';
  return [w.element, ...(w.fields ?? []), ...(w.relationships ?? [])].filter((e) => passed(e) && e.reviewStatus !== 'accepted').map((e) => e.id);
}

export async function runSaveSequence(o: SaveSequenceOptions): Promise<SaveOutcome> {
  o.onStep?.('write');
  let written: WrittenElements;
  if (o.write) written = await o.write(o.modelVersion);
  else if (o.element) written = { modelVersion: o.modelVersion, element: o.element };
  else throw new Error('A save without a write needs the stored element');

  let version = written.modelVersion;
  const stored = o.write !== undefined;
  const name = written.element.name;
  /** What was not done, in sentences after "x was saved". */
  const notes: string[] = [];
  let broken = false;

  // 2. The check of each relationship and metric written
  const recheck = async (e: ModelElement): Promise<ModelElement> => {
    if (broken || o.skipCheck || !isChecked(e)) return e;
    try {
      const r = await recheckElement(o.modelId, e.id, version);
      version = r.modelVersion;
      return r.element;
    } catch (err) {
      notes.push(`The check result of ${e.name} could not be stored: ${stepError(err)}.`);
      // The version is no longer known, so no later step can be sent
      if (isStaleVersion(err) || gotNoAnswer(err)) broken = true;
      return e;
    }
  };
  if (!o.skipCheck && (isChecked(written.element) || (written.relationships ?? []).length > 0)) o.onStep?.('check');
  const element = await recheck(written.element);
  const relationships: ModelElement[] = [];
  for (const r of written.relationships ?? []) relationships.push(await recheck(r));
  written = { ...written, element, ...(written.relationships ? { relationships } : {}) };

  // 3. Accept
  let accepted = element.reviewStatus === 'accepted';
  const already = accepted;
  if (o.accept && !broken) {
    if (written.notAccepted) {
      notes.push(`It was not accepted: ${written.notAccepted}.`);
    } else if (isChecked(element) && element.checkStatus !== 'passed') {
      const why = NOT_ACCEPTED[element.checkStatus as Exclude<CheckStatus, 'passed'>];
      notes.push(accepted ? `It is still accepted from before, but ${why}.` : `It was not accepted: ${why}.`);
    } else {
      const ids = (o.acceptIds ?? defaultAcceptIds)(written);
      const done = new Set<string>();
      o.onStep?.('accept');
      try {
        if (ids.length === 1) {
          version = (await reviewElement(o.modelId, ids[0], 'accepted', version)).modelVersion;
          done.add(ids[0]);
        } else {
          for (let i = 0; i < ids.length; i += BULK_LIMIT) {
            const part = ids.slice(i, i + BULK_LIMIT);
            version = (await bulkElements(o.modelId, { action: 'accept', ids: part }, version)).modelVersion;
            part.forEach((id) => done.add(id));
          }
        }
        const left = relationships.filter((r) => r.reviewStatus !== 'accepted' && !done.has(r.id)).length;
        if (left > 0) notes.push(`${plural(left, 'relationship was', 'relationships were')} not accepted, because the check did not pass.`);
      } catch (err) {
        notes.push(done.size > 0 ? `Only a part was accepted: ${stepError(err)}.` : `It was not accepted: ${stepError(err)}.`);
      }
      const mark = (e: ModelElement): ModelElement => (done.has(e.id) ? { ...e, reviewStatus: 'accepted' } : e);
      written = {
        ...written,
        element: mark(written.element),
        ...(written.fields ? { fields: written.fields.map(mark) } : {}),
        ...(written.relationships ? { relationships: written.relationships.map(mark) } : {}),
      };
      accepted = written.element.reviewStatus === 'accepted';
    }
  } else if (o.accept && !accepted) {
    notes.push('It was not accepted.');
  }

  const complete = notes.length === 0;
  const did = o.accept && accepted ? (stored ? (already ? 'saved' : 'saved and accepted') : 'accepted') : stored ? 'saved' : 'unchanged';
  return {
    stored,
    accepted,
    complete,
    message: complete ? `${name} ${did}` : `${name}${did === 'unchanged' ? ' was not changed' : ` was ${did}`}. ${notes.join(' ')}`,
    modelVersion: version,
    element: written.element,
    written,
  };
}
