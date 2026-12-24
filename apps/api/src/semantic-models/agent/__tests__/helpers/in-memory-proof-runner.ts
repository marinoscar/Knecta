/**
 * A relationship proof runner over in-memory tables (SMQ.7 tests). Computes
 * the same counts as the SQL in `discovery/relationship-proof-sql.ts`:
 * uniqueness, containment and orphans, join probe, copy of the key and integer range, with
 * the optional text cast (values compared as strings). No database.
 */
import type {
  RelationshipProofRequest,
  RelationshipProofResult,
} from '../../../../discovery/relationship-proof-sql';
import type { ProofRunner } from '../../relationships/prove-relationship';

export type Rows = Record<string, Record<string, unknown>[]>;

const present = (v: unknown) => v !== null && v !== undefined;

export function inMemoryProofRunner(
  rows: Rows,
  opts: { fail?: (request: RelationshipProofRequest) => Error | null; delayMs?: (request: RelationshipProofRequest) => number } = {},
): ProofRunner & { calls: RelationshipProofRequest[] } {
  const calls: RelationshipProofRequest[] = [];
  const table = (name: string) => rows[name] ?? [];
  const tuple = (row: Record<string, unknown>, cols: string[], cast: boolean) =>
    JSON.stringify(cols.map((c) => (cast ? String(row[c]) : row[c])));
  const nonNull = (row: Record<string, unknown>, cols: string[]) => cols.every((c) => present(row[c]));

  const runner = {
    calls,
    async runRelationshipProof(_c: string, _d: string, request: RelationshipProofRequest): Promise<{ data: RelationshipProofResult }> {
      calls.push(request);
      const err = opts.fail?.(request);
      if (err) throw err;
      const delay = opts.delayMs?.(request) ?? 0;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      switch (request.kind) {
        case 'uniqueness': {
          const rs = table(request.table).filter((r) => nonNull(r, request.columns));
          return { data: { rows: rs.length, distinct: new Set(rs.map((r) => tuple(r, request.columns, false))).size } };
        }
        case 'containment':
        case 'probe': {
          const cast = request.castToText;
          const from = table(request.from.table).filter((r) => nonNull(r, request.from.columns));
          const to = new Set(
            table(request.to.table)
              .filter((r) => nonNull(r, request.to.columns))
              .map((r) => tuple(r, request.to.columns, cast)),
          );
          // Without a cast, values of different JS types never compare equal (like a typed join)
          const matches = (r: Record<string, unknown>) => to.has(tuple(r, request.from.columns, cast));
          if (request.kind === 'probe') return { data: { hit: from.some(matches) } };
          const distinct = new Map<string, boolean>();
          for (const r of from) distinct.set(tuple(r, request.from.columns, cast), matches(r));
          return {
            data: {
              fromRows: from.length,
              fromDistinct: distinct.size,
              matchedDistinct: [...distinct.values()].filter(Boolean).length,
              orphanRows: from.filter((r) => !matches(r)).length,
            },
          };
        }
        case 'key_copy': {
          const rs = table(request.table).filter((r) => present(r[request.column]));
          const same = rs.filter((r) => tuple(r, [request.column], request.castToText) === tuple(r, [request.other], request.castToText) && present(r[request.other]));
          return { data: { rows: rs.length, same: same.length } };
        }
        case 'integer_range': {
          const vals = table(request.table).map((r) => r[request.column]).filter(present).map(Number);
          if (vals.length === 0) return { data: { distinct: 0, span: 0 } };
          return { data: { distinct: new Set(vals).size, span: Math.max(...vals) - Math.min(...vals) + 1 } };
        }
      }
    },
  };
  return runner;
}
