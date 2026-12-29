/**
 * The save of a new dataset from a query (#672 on the route of #670).
 *
 * `POST elements/from-query` stores the dataset from the query, its name and
 * its key: the API tests the query again itself, makes one field per result
 * column and checks the key. What the person wrote besides (descriptions,
 * display names, synonyms, a computed field) is then put on the stored
 * dataset with one replace. When that second write fails the dataset exists
 * all the same, so it is reported as saved, with what was left out.
 */
import { ApiError } from '../../../../../services/api';
import { gotNoAnswer } from '../../../../../services/http';
import { isStaleVersion, writeErrorMessage } from '../../../../../services/semanticModelElements';
import { replaceElement, type Fragment } from '../../../../../services/semanticModelAuthoring';
import { chosenConnectionMessage, createQueryDataset, queryCreateErrorMessage, queryReasonSentence, type QuerySourceBody } from '../../../../../services/semanticModelDatasetQueries';
import { knectaValue, setKnectaValue } from '../../../review/datasetDocument';
import type { WrittenElements } from '../../saveSequence';
import { nameOf, withPrimaryKey, withText } from '../datasetDraft';

const keyOf = (dataset: Fragment): string[] => (Array.isArray(dataset.primary_key) ? dataset.primary_key.filter((k): k is string => typeof k === 'string') : []);

/** The person changed more than the name and the key of what the query step made. */
export function editedBeyondNameAndKey(draft: Fragment, start: Fragment): boolean {
  const same = withPrimaryKey(withText(start, 'name', nameOf(draft)), keyOf(draft));
  return JSON.stringify(same) !== JSON.stringify(withPrimaryKey(draft, keyOf(draft)));
}

/** The draft as a replacement of the stored dataset: its query and the sources the API recorded stay. */
function replacement(draft: Fragment, stored: Fragment): Fragment {
  const next = JSON.parse(JSON.stringify(draft)) as Record<string, unknown>;
  next.source = stored.source;
  for (const key of ['source_kind', 'source_keys']) {
    const value = knectaValue(stored, key);
    if (value !== undefined) setKnectaValue(next, key, value);
  }
  return next;
}

/**
 * A refused write of a query dataset with its reason in words. The details
 * are left out: the problems of a query have a line, not a place in the
 * fragment, so the editor must not read them as problems of the form.
 * `chosen`: the query is on a connection the model does not have (#1324).
 */
export function inWords(err: unknown, chosen = false): unknown {
  if (!(err instanceof ApiError) || isStaleVersion(err)) return err;
  const connection = chosen ? chosenConnectionMessage(err) : null;
  const words = connection ? `${connection} Nothing was saved.` : QUERY_CODES.has(err.code ?? '') || err.status === 429 ? queryCreateErrorMessage(err, chosen) : null;
  return words ? new ApiError(words, err.status === 422 ? 400 : err.status, 'QUERY_DATASET_REFUSED') : err;
}

const QUERY_CODES = new Set(['ELEMENT_EXISTS', 'PRIMARY_KEY_REQUIRED', 'QUERY_NOT_READ_ONLY', 'QUERY_TABLE_NOT_FOUND', 'QUERY_FAILS', 'CONNECTION_UNAVAILABLE', 'QUERY_DROPS_FIELDS', 'QUERY_DATASETS_DISABLED', 'QUERY_TOO_LONG', 'SOURCE_REQUIRED', 'SOURCE_NOT_FOUND', 'MULTI_SOURCE_NOT_SUPPORTED']);

/** #1324: a refused check of a query on a chosen connection, in words about that connection; any other error as it is. */
export function checkInWords(err: unknown): unknown {
  const words = isStaleVersion(err) ? null : chosenConnectionMessage(err);
  return words ? new ApiError(words, (err as ApiError).status, 'QUERY_DATASET_REFUSED') : err;
}

export interface NewQueryDatasetSave {
  written: WrittenElements;
  /** What the person should know besides "saved": a key that is not proven, texts that were not stored. */
  notes: string[];
}

/** `at`: where the query runs (`querySourceBody`). A model with several sources needs it (422 `SOURCE_REQUIRED`); a connection the model lacks joins it with this save. */
export async function saveNewQueryDataset(modelId: string, draft: Fragment, start: Fragment, modelVersion: number, at: QuerySourceBody = {}): Promise<NewQueryDatasetSave> {
  let created;
  try {
    created = await createQueryDataset(
      modelId,
      { sql: typeof draft.source === 'string' ? draft.source : '', name: nameOf(draft).trim(), primaryKey: keyOf(draft), ...at },
      modelVersion,
    );
  } catch (err) {
    throw inWords(err, at.datasetSource !== undefined);
  }
  const notes: string[] = [];
  if (created.check.status === 'failed') notes.push(`Its check failed: ${queryReasonSentence(created.check.reasonCode) ?? 'see the dataset in the review list.'}`);
  else if (created.check.status === 'inconclusive') notes.push('Its check could not be finished: check it again from the dataset.');

  // "Save and accept" accepts only what the check the API ran on the stored dataset passed
  const notAccepted = created.check.status === 'failed' ? 'its check failed when it was stored' : created.check.status === 'inconclusive' ? 'its check could not be finished when it was stored' : null;
  let written: WrittenElements = { modelVersion: created.modelVersion, element: created.element, ...(created.fields ? { fields: created.fields } : {}), ...(notAccepted ? { notAccepted } : {}) };
  if (editedBeyondNameAndKey(draft, start)) {
    try {
      const replaced = await replaceElement(modelId, created.element.id, { fragment: replacement(draft, created.fragment) }, created.modelVersion);
      written = { ...written, modelVersion: replaced.modelVersion, element: replaced.element };
    } catch (err) {
      const why = gotNoAnswer(err) ? 'the server did not answer' : writeErrorMessage(err).replace(/\.$/, '');
      notes.push(`The descriptions and other texts you wrote were not stored: ${why}. Open the dataset to write them again.`);
    }
  }
  return { written, notes };
}
