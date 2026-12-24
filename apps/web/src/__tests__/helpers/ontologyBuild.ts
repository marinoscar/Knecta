import type { OntologyBuild, OntologyBuildStep, OntologyBuildStepKey } from '../../types';

const KEYS: OntologyBuildStepKey[] = ['load_graph', 'embed_graph', 'seed_concepts', 'project_concepts', 'embed_concepts'];

/** The example of #694: step 2 of 5, 6,400 of 10,500 texts, 27%. `steps` overrides steps by key. */
export function ontologyBuild(over: Omit<Partial<OntologyBuild>, 'steps'> & { steps?: Partial<Record<OntologyBuildStepKey, Partial<OntologyBuildStep>>> } = {}): OntologyBuild {
  const base: Partial<Record<OntologyBuildStepKey, Partial<OntologyBuildStep>>> = {
    load_graph: { state: 'done', done: 10_501, total: 10_501 },
    embed_graph: { state: 'running', done: 6_400, total: 10_500 },
  };
  const { steps, ...rest } = over;
  return {
    kind: 'create',
    status: 'running',
    percent: 27,
    stepIndex: 2,
    stepCount: 5,
    startedAt: new Date(Date.now() - 80_000).toISOString(),
    finishedAt: null,
    report: null,
    ...rest,
    steps: KEYS.map((key) => ({ key, state: 'waiting', done: 0, total: 0, errorCode: null, ...base[key], ...steps?.[key] })),
  };
}

const DONE = { state: 'done', done: 10, total: 10 } as const;

/** Step 4 failed: ready, but the business concepts are not connected. */
export const partialBuild = (errorCode = 'graph_out_of_memory') =>
  ontologyBuild({
    status: 'partial', percent: 45, stepIndex: 4, finishedAt: '2026-12-23T10:05:00Z',
    steps: { embed_graph: DONE, seed_concepts: DONE, project_concepts: { state: 'failed', done: 3, total: 10, errorCode } },
  });

/** Step 1 failed: there is no graph. */
export const failedBuild = (errorCode = 'graph_out_of_memory') =>
  ontologyBuild({
    status: 'failed', percent: 6, stepIndex: 1, finishedAt: '2026-12-23T10:05:00Z',
    steps: { load_graph: { state: 'failed', done: 16_000, total: 42_001, errorCode }, embed_graph: { state: 'waiting', done: 0, total: 0 } },
  });

/** Ended well, but steps 2 and 5 were skipped: no embedding provider is set up. */
export const completedWithoutSearch = () => {
  const skipped = { state: 'skipped', done: 0, total: 0, errorCode: 'no_embedding_provider' } as const;
  return ontologyBuild({
    status: 'completed', percent: 100, stepIndex: 5, finishedAt: '2026-12-23T10:05:00Z',
    steps: { embed_graph: skipped, seed_concepts: DONE, project_concepts: DONE, embed_concepts: skipped },
  });
};
