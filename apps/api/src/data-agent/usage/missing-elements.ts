import { list, record, text } from './read-metadata';
import { MISSING_KINDS, MISSING_ROLE } from './usage-codes';
import type { DeriveInput, MissingElement } from './usage.types';

/**
 * What a question needed and the data does not have (BF.7, #1234), from the
 * stored metadata of its answer: the concepts of a refusal, and the items an
 * answer noted (`dataGaps`) or answered without (`partialGaps`). Pure; any
 * other shape is ignored. Spec: docs/specs/QUESTION-USAGE.md, "Data gaps".
 */
export function missingNames(metadata: unknown): string[] {
  const meta = record(metadata);
  if (!meta) return [];
  const known = (item: unknown): boolean => (MISSING_KINDS as readonly unknown[]).includes(record(item)?.kind);
  const items = [
    ...list(record(meta.cannotAnswer)?.concepts),
    ...[...list(meta.dataGaps), ...list(meta.partialGaps)].filter(known),
  ];
  return [...new Set(items.flatMap((item) => text(record(item)?.name) ?? []))];
}

/** Those the business model has, each once, with the kind it has there. */
export function missingElements(metadata: unknown, items: DeriveInput['businessItems']): MissingElement[] {
  if (!items) return [];
  const found = new Map<string, MissingElement>();
  for (const name of missingNames(metadata)) {
    const item = items.get(name);
    if (item) found.set(item.name, { kind: item.kind, name: item.name, role: MISSING_ROLE });
  }
  return [...found.values()];
}
