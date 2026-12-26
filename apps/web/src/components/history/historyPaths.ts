/**
 * Where the history pages of a subject are (#1174). The components take these,
 * so a business layer can mount them under its own addresses.
 */
export interface HistoryPaths {
  /** The list of versions. */
  list: string;
  /** One version, with an element open. */
  version: (version: number, lineageId?: string) => string;
  /** Without the later one, the page takes the current version; without both, the last two. */
  compare: (from?: number, to?: number) => string;
  element: (lineageId: string) => string;
}

/** `under`: the pages of a version, a comparison and an element. */
const pathsOf = (list: string, under: string): HistoryPaths => ({
  list,
  version: (version, lineageId) => `${under}/${version}${lineageId ? `?element=${encodeURIComponent(lineageId)}` : ''}`,
  compare: (from, to) => {
    const query = [from === undefined ? '' : `from=${from}`, to === undefined ? '' : `to=${to}`].filter(Boolean).join('&');
    return `${under}/compare${query ? `?${query}` : ''}`;
  },
  element: (lineageId) => `${under}/elements/${encodeURIComponent(lineageId)}`,
});

export function modelHistoryPaths(modelId: string): HistoryPaths {
  const list = `/semantic-models/${modelId}/history`;
  return pathsOf(list, list);
}

/** Of a business ontology: the list is a tab of the ontology page. */
export const businessHistoryPaths = (ontologyId: string): HistoryPaths => pathsOf(`/ontologies/${ontologyId}?section=history`, `/ontologies/${ontologyId}/history`);

/** For a panel, which knows the id of the element and not its lineage. The page goes on to the address above. */
export const modelElementHistoryPath = (modelId: string, elementId: string) => `/semantic-models/${modelId}/elements/${encodeURIComponent(elementId)}/history`;

/** The same for a concept, which its drawer knows by name. */
export const conceptHistoryPath = (ontologyId: string, name: string) => `/ontologies/${ontologyId}/concepts/${encodeURIComponent(name)}/history`;
