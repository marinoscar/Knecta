/** A warehouse for the specs of the full examination (#578): every call is scripted, no database. */
import type { ExaminationClient, FullCheckContext } from '../checks/full/examination';
import { ExaminationGate } from '../checks/full/examination';
import type { RelationshipProofRequest } from '../../../discovery/relationship-proof-sql';

/** Text the fake warehouse puts in its errors; no finding may hold it. */
export const SECRET = 'Lucía Hernández';

export const timings = { connectMs: 0, elapsedMs: 1, reused: true };

export const engineError = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});

export interface ProofCounts {
  keyRows?: number;
  keyDistinct?: number;
  hit?: boolean;
  fromRows?: number;
  fromDistinct?: number;
  matchedDistinct?: number;
  orphanRows?: number;
  /** Rows in which another target column equals the key; none unless given. */
  sameRows?: number;
}

/** Proof answers of a clean join unless overridden; a decoy column (another target column) matches nothing. */
export function proofAnswer(request: RelationshipProofRequest, counts: ProofCounts = {}, target?: string) {
  const c = { keyRows: 100, keyDistinct: 100, hit: true, fromRows: 1000, fromDistinct: 100, matchedDistinct: 100, orphanRows: 0, sameRows: 0, ...counts };
  switch (request.kind) {
    case 'uniqueness':
      return { rows: c.keyRows, distinct: c.keyDistinct };
    case 'probe':
      return { hit: c.hit };
    case 'containment':
      if (target && request.to.columns[0] !== target) return { fromRows: c.fromRows, fromDistinct: c.fromDistinct, matchedDistinct: 0, orphanRows: c.fromRows };
      return { fromRows: c.fromRows, fromDistinct: c.fromDistinct, matchedDistinct: c.matchedDistinct, orphanRows: c.orphanRows };
    case 'key_copy':
      return { rows: c.keyRows, same: c.sameRows };
    default:
      return { distinct: 5, span: 1000 };
  }
}

export function fakeClient(over: Partial<Record<keyof ExaminationClient, (...args: any[]) => any>> = {}) {
  const client = {
    runRelationshipProof: jest.fn(async (_c: string, _d: string, request: RelationshipProofRequest) => ({ data: proofAnswer(request) })),
    validateQuery: jest.fn(async () => ({ data: { ok: true }, timings })),
    executeQuery: jest.fn(async () => ({ data: { columns: ['v'], rows: [[1]], rowCount: 1, truncated: false }, timings })),
  };
  for (const [name, impl] of Object.entries(over)) (client as any)[name] = jest.fn(impl);
  return client;
}

export function examination(
  client: ReturnType<typeof fakeClient>,
  { concurrency = 1, deadlineMs = 60_000, signal = new AbortController().signal, onProgress }: {
    concurrency?: number;
    deadlineMs?: number;
    signal?: AbortSignal;
    onProgress?: FullCheckContext['onProgress'];
  } = {},
): FullCheckContext {
  return {
    gate: new ExaminationGate({ concurrency, deadlineAt: Date.now() + deadlineMs, signal }),
    warehouse: { discovery: client as unknown as ExaminationClient, connectionId: 'connection-1', databaseName: 'warehouse', databaseType: 'postgresql' },
    ...(onProgress ? { onProgress } : {}),
  };
}
