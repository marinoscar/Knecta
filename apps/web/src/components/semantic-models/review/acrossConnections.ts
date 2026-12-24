/** Which relationships of a model link two connections (#646). The API has no filter for them: `listElementsWhere` keeps them. */
import type { ModelElement } from '../../../services/semanticModelElements';
import type { SemanticModelSource } from '../../../types';
import { placeOfDataset, severalSources } from '../modelSources';
import { isCrossSource } from './crossSourceProof';
import { knectaValue } from './datasetDocument';
import { relationshipEvidence } from './relationshipEvidence';

type Obj = Record<string, unknown>;
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter((e): e is Obj => typeof e === 'object' && e !== null) : []);

export interface AcrossConnections {
  /** The model has several sources, or one of its relationships says so. */
  several: boolean;
  isAcross: (r: Pick<ModelElement, 'key' | 'summary' | 'evidence'>) => boolean;
}

/** From the proof, the `cross_source` mark of the stored relationship, or the sources of its two datasets. */
export function acrossConnectionsOf(document: Record<string, unknown> | null, sources: readonly SemanticModelSource[] | undefined): AcrossConnections {
  const model = objects(document?.semantic_model)[0];
  const several = severalSources(sources);
  const placed = new Map(several ? objects(model?.datasets).map((d) => [String(d.name), placeOfDataset(d, sources)?.source.key]) : []);
  const marked = new Set(objects(model?.relationships).filter((r) => knectaValue(r, 'cross_source') === true).map((r) => String(r.name)));
  return {
    several: several || marked.size > 0,
    isAcross: (r) => {
      if (isCrossSource(relationshipEvidence(r)) || marked.has(r.key)) return true;
      const [from, to] = [placed.get(r.summary.from ?? ''), placed.get(r.summary.to ?? '')];
      return from !== undefined && to !== undefined && from !== to;
    },
  };
}
