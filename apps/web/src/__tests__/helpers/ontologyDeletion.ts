import type { OntologyDeletion, OntologyDeletionPreview, OntologyDeletionStep, OntologyDeletionStepKey } from '../../types';

const KEYS: OntologyDeletionStepKey[] = ['take_out_of_use', 'delete_graph', 'delete_glossary', 'delete_chats', 'delete_rest'];

/** The example of #744: step 2 of 5, 8,412 of 14,380, 45%. */
export function ontologyDeletion(over: Omit<Partial<OntologyDeletion>, 'steps'> & { steps?: Partial<Record<OntologyDeletionStepKey, Partial<OntologyDeletionStep>>> } = {}): OntologyDeletion {
  const base: Partial<Record<OntologyDeletionStepKey, Partial<OntologyDeletionStep>>> = {
    take_out_of_use: { state: 'done', done: 1, total: 1 },
    delete_graph: { state: 'running', done: 8_412, total: 14_380 },
  };
  const { steps, ...rest } = over;
  return {
    status: 'running',
    percent: 45,
    stepIndex: 2,
    stepCount: 5,
    errorCode: null,
    startedAt: new Date().toISOString(),
    startedBy: { id: 'u-2', displayName: 'María López' },
    stoppedAt: null,
    ...rest,
    steps: KEYS.map((key) => ({ key, state: 'waiting', done: 0, total: null, errorCode: null, ...base[key], ...steps?.[key] })),
  };
}

export const stoppedDeletion = (): OntologyDeletion =>
  ontologyDeletion({
    status: 'stopped',
    errorCode: 'graph_unavailable',
    stoppedAt: new Date().toISOString(),
    steps: { delete_graph: { state: 'failed', done: 8_412, total: 14_380, errorCode: 'graph_unavailable' } },
  });

export function deletionPreview(over: Partial<OntologyDeletionPreview> = {}): OntologyDeletionPreview {
  return {
    chats: { count: 47, people: 9, yours: 12, activeShares: 6 },
    concepts: { count: 386, byPeople: 124 },
    verifiedQueries: 23,
    graph: { datasets: 412, fields: 13_640, metrics: 10, relationships: 318 },
    checkups: 58,
    semanticModel: { id: 'm-1', name: 'Upstream operations' },
    blockedBy: null,
    ...over,
  };
}
