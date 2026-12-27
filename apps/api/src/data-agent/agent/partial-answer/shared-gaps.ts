/**
 * What a public share link shows of an answer's missing items (BF.6, #1233):
 * the contract fields only, whatever the stored message holds.
 *
 * `dataGaps` is shared with a refusal only. An answer in mode `observe` looks
 * to everyone as it would without the guard, and so does its share.
 */
import type { GapItem, PartialGap } from '../types';
import { MAX_DEFINITION_CHARS } from '../utils/concept-coverage';

const KINDS: readonly unknown[] = ['concept', 'attribute', 'relationship'] satisfies GapItem['kind'][];
const LEFT_OUT: readonly unknown[] = ['column', 'filter'] satisfies PartialGap['leftOut'][];

function sharedItem(raw: any): GapItem | null {
  if (!KINDS.includes(raw?.kind) || typeof raw.name !== 'string' || typeof raw.displayName !== 'string') return null;
  const definition = typeof raw.definition === 'string' ? raw.definition.slice(0, MAX_DEFINITION_CHARS) : null;
  return { kind: raw.kind, name: raw.name, displayName: raw.displayName, definition };
}

const list = (raw: unknown): unknown[] => (Array.isArray(raw) ? raw : []);

export function sharedGaps(metadata: Record<string, any>): { businessOnly?: true; dataGaps?: GapItem[]; partialGaps?: PartialGap[] } {
  const dataGaps = metadata.cannotAnswer ? list(metadata.dataGaps).flatMap((g) => sharedItem(g) ?? []) : [];
  const partialGaps = list(metadata.partialGaps).flatMap((g: any) => {
    const item = sharedItem(g);
    return item && LEFT_OUT.includes(g.leftOut) ? [{ ...item, leftOut: g.leftOut as PartialGap['leftOut'], ...(g.notShown === true ? { notShown: true as const } : {}) }] : [];
  });
  return {
    ...(metadata.businessOnly === true ? { businessOnly: true as const } : {}),
    ...(dataGaps.length > 0 ? { dataGaps } : {}),
    ...(partialGaps.length > 0 ? { partialGaps } : {}),
  };
}
