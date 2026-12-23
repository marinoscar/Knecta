/**
 * The element an open editor replaces, read again by its id after a stale
 * version (#624): its row, its fragment and the model version they belong to,
 * from one answer. The id survives a rename; the key and the name do not, so
 * nothing here looks an element up by name.
 */
import { ApiError } from '../../../services/api';
import type { Fragment } from '../../../services/semanticModelAuthoring';
import type { ModelElement } from '../../../services/semanticModelElements';
import { getElementDetail, type ElementDetail } from '../../../services/semanticModelRegeneration';

/** The row and the fragment of the stored element a draft is based on. */
export interface StoredElement {
  element: ModelElement;
  fragment: Fragment;
}

export type StoredRead =
  | { found: true; version: number; stored: StoredElement }
  /** It cannot be saved any more. `element`: its row, when it still has one. `reason`: a sentence. */
  | { found: false; reason: string; element: ModelElement | null };

/** The dataset inside an element's key: `orders.status`, `orders::total`. */
function datasetOf(kind: ModelElement['kind'], key: string, name: string): string | null {
  if (kind === 'dataset') return key;
  if (kind === 'field') return key.slice(0, -(name.length + 1));
  if (kind === 'metric' && key.includes('::')) return key.slice(0, key.indexOf('::'));
  return null;
}

/** The detail as a list row. It has no summary, so the one of the row before stays until the list loads again. */
function rowOf(before: ModelElement, detail: ElementDetail): ModelElement {
  const { fragment, regeneratedProposal, modelVersion: _version, ...row } = detail;
  const name = typeof fragment?.name === 'string' ? fragment.name : before.name;
  return {
    ...before,
    ...row,
    name,
    dataset: datasetOf(detail.kind, detail.key, name),
    regeneratedProposal: regeneratedProposal ? before.regeneratedProposal : null,
  };
}

/** Throws when the element could not be read: that says nothing about whether it is still there. */
export async function readStoredElement(modelId: string, before: ModelElement): Promise<StoredRead> {
  let detail: ElementDetail;
  try {
    detail = await getElementDetail(modelId, before.id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { found: false, reason: `${before.name} is no longer in the model.`, element: null };
    throw err;
  }
  const element = rowOf(before, detail);
  if (detail.reviewStatus === 'rejected') return { found: false, reason: `${element.name} was rejected, so it is no longer in the model.`, element };
  if (!detail.inModel) return { found: false, reason: `${element.name} is no longer in the model.`, element };
  // In the model without a fragment: the model changed while the answer was put together
  if (!detail.fragment) throw new Error('The model changed while it was read.');
  return { found: true, version: detail.modelVersion, stored: { element, fragment: detail.fragment } };
}

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The typed YAML with another top-level `name`, comments and layout kept; null when the line is not there as expected. */
export function renameInYaml(text: string, from: string, to: string): string | null {
  const line = new RegExp(`^(name:[ \\t]*)(['"]?)${escaped(from)}\\2(?=[ \\t]*(?:#.*)?\\r?$)`, 'm');
  return line.test(text) ? text.replace(line, (_all, key: string) => `${key}${JSON.stringify(to)}`) : null;
}
