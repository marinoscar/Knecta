/**
 * Which relationships of a model link two connections (#646). The API has no
 * filter for them, so the filter reads the relationships page by page and
 * keeps them here.
 */
import { listElements, type ElementPage, type ModelElement } from '../../../services/semanticModelElements';
import { isCrossSource } from './crossSourceProof';
import { knectaValue } from './datasetDocument';
import { relationshipEvidence } from './relationshipEvidence';

const READ_PAGE = 100;
const SHOWN_PAGE = 50;

type Obj = Record<string, unknown>;
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((e): e is Obj => typeof e === 'object' && e !== null) : []);

export interface AcrossConnections {
  /** The model's datasets come from several connections, or one of its relationships says so. */
  several: boolean;
  isAcross: (r: Pick<ModelElement, 'key' | 'summary' | 'evidence'>) => boolean;
}

/** From the stored document: the `source_key` of its datasets and the `cross_source` of its relationships. */
export function acrossConnectionsOf(document: Record<string, unknown> | null): AcrossConnections {
  const model = objects(document?.semantic_model)[0];
  const keys = new Map<string, string>();
  for (const d of objects(model?.datasets)) {
    const key = knectaValue(d, 'source_key');
    if (typeof key === 'string' && key) keys.set(String(d.name), key);
  }
  const marked = new Set(objects(model?.relationships).filter((r) => knectaValue(r, 'cross_source') === true).map((r) => String(r.name)));
  return {
    several: new Set(keys.values()).size > 1 || marked.size > 0,
    isAcross: (r) => {
      if (isCrossSource(relationshipEvidence(r)) || marked.has(r.key)) return true;
      const [from, to] = [keys.get(r.summary.from ?? ''), keys.get(r.summary.to ?? '')];
      return from !== undefined && to !== undefined && from !== to;
    },
  };
}

/** One page of the relationships between connections, in the API's order. */
export async function listAcrossConnections(modelId: string, isAcross: AcrossConnections['isAcross'], q: string, page: number): Promise<ElementPage> {
  const found: ModelElement[] = [];
  let answer: ElementPage;
  let read = 0;
  do {
    read += 1;
    answer = await listElements(modelId, { kind: 'relationship', ...(q ? { q } : {}), page: read, pageSize: READ_PAGE });
    found.push(...answer.items.filter(isAcross));
  } while (read < answer.totalPages);
  return {
    items: found.slice((page - 1) * SHOWN_PAGE, page * SHOWN_PAGE),
    total: found.length,
    page,
    pageSize: SHOWN_PAGE,
    totalPages: Math.ceil(found.length / SHOWN_PAGE),
    modelVersion: answer.modelVersion,
  };
}
