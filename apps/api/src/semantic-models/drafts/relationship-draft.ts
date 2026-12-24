/**
 * SMA.4 (#622): the relationship draft. The model proposes joins; code keeps
 * only those whose datasets and fields exist, that connect what was asked
 * for, and that neither the model nor the editor holds already. Pure: no
 * database, no logging.
 */
import { z } from 'zod';
import { knectaValue, setKnectaValues } from '../agent/osi/knecta-extensions';
import { relationshipName } from '../agent/relationships/relationship-proposals';
import { definitionOf } from '../elements/element-document';
import { sourceColumnOf } from '../elements/source-columns';
import { buildDatasetFacts, datasetsOf, fieldsOf, profileFromEvidence } from '../suggestions/suggestion-input';
import { datasetPlaceKey } from '../sources/dataset-relation';
import type { SourceRef } from '../sources/dataset-source';
import { promptConnectionOfDataset, type RunSource } from '../sources/run-sources';
import { fieldType } from './dataset-draft';
import { clone, fitDatasets, freeName, isObj, norm, resolveDataset, setRelationshipDescription, text } from './draft-document';
import {
  DROP_REASONS,
  MAX_DRAFT_REASON_LENGTH,
  type Draft,
  type Dropped,
  type Fragment,
  type StoredEvidence,
} from './draft-types';
import { formatRelationshipDataset, type RelationshipPromptDataset, type RelationshipPromptJoin } from './prompts/relationship-draft.prompt';

export const DraftedRelationshipSchema = z.object({
  from: z.string().min(1).describe('Dataset with many rows, exactly as given'),
  from_columns: z.array(z.string().min(1)).min(1).max(20).describe('Its fields, paired by position with to_columns'),
  to: z.string().min(1).describe('Dataset where the columns identify one row, exactly as given'),
  to_columns: z.array(z.string().min(1)).min(1).max(20),
  cardinality: z.enum(['many_to_one', 'one_to_one']),
  description: z.string().max(2000).nullable().describe('What the join means, in one or two plain sentences'),
  reason: z.string().max(2000).describe('The evidence, in one short sentence'),
});

export const DraftRelationshipsOutputSchema = z.object({
  relationships: z.array(DraftedRelationshipSchema).describe('Relationships, the most certain first; may be empty'),
});

/** What a request is about: one relationship between two datasets, or candidates that touch one. */
export type RelationshipScope = { pair: [string, string] } | { anchor: string };

export function joinOf(fragment: unknown): RelationshipPromptJoin | null {
  if (!isObj(fragment)) return null;
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  const join = { from: text(fragment.from), fromColumns: strings(fragment.from_columns), to: text(fragment.to), toColumns: strings(fragment.to_columns) };
  return join.from && join.to && join.fromColumns.length > 0 && join.fromColumns.length === join.toColumns.length ? join : null;
}

/** Joins with the same key are the same relationship: direction, column order and letter case ignored. */
export function joinKey(j: RelationshipPromptJoin): string {
  const pairs = j.fromColumns.map((c, i) => [`${norm(j.from)}.${norm(c)}`, `${norm(j.to)}.${norm(j.toColumns[i])}`].sort().join('='));
  return pairs.sort().join('&');
}

/** `joinKey` with the direction kept: a proof measures the "from" side against the "to" side. */
function directedJoinKey(j: RelationshipPromptJoin): string {
  const pairs = j.fromColumns.map((c, i) => `${norm(c)}=${norm(j.toColumns[i])}`).sort();
  return [norm(j.from), norm(j.to), ...pairs].join('&');
}

/** The relationships of the document, without the one being edited. */
export function otherRelationships(doc: unknown, ownKey: string | null): RelationshipPromptJoin[] {
  const list: unknown[] = definitionOf(doc)?.relationships ?? [];
  return (Array.isArray(list) ? list : [])
    .filter((r) => isObj(r) && (ownKey === null || r.name !== ownKey))
    .map(joinOf)
    .filter((j): j is RelationshipPromptJoin => j !== null);
}

/**
 * The datasets a prompt receives. Two datasets when both ends are given; else
 * the anchor and as many others as fit, those that share a field name with it
 * (or are named by one of its fields) first.
 */
export function relationshipPromptDatasets(
  doc: unknown,
  scope: RelationshipScope,
  evidence: StoredEvidence,
  /** Datasets whose stored profile counts still hold. */
  hasEvidence: (name: string) => boolean,
  budget: number,
  sources: readonly RunSource[] = [],
): { datasets: RelationshipPromptDataset[]; omitted: string[] } {
  const wanted = 'pair' in scope ? new Set(scope.pair) : null;
  const all = datasetsOf(doc)
    .filter((d) => !wanted || wanted.has(d.name))
    .map((d): RelationshipPromptDataset => {
      const own = hasEvidence(d.name);
      const facts = buildDatasetFacts(d, own ? evidence.dataset.get(d.name) : undefined);
      const uniqueKeys: string[][] = Array.isArray(d.unique_keys) ? d.unique_keys.filter((k: unknown) => Array.isArray(k)) : [];
      return {
        name: d.name,
        connection: promptConnectionOfDataset(d, sources),
        label: facts.label,
        description: facts.description,
        primaryKey: facts.primaryKey,
        uniqueKeys,
        rowCountEstimate: facts.rowCountEstimate,
        // A computed field is no column to join on
        fields: fieldsOf(d)
          .filter((f) => sourceColumnOf(f) !== null)
          .map((f) => {
            const profile = own ? profileFromEvidence(evidence.field.get(`${d.name}.${f.name}`)) : undefined;
            return {
              name: f.name,
              dataType: fieldType(f),
              isPrimaryKey: facts.primaryKey.length === 1 && norm(facts.primaryKey[0]) === norm(f.name),
              isUnique: profile?.isUnique === true || uniqueKeys.some((k) => k.length === 1 && norm(k[0]) === norm(f.name)),
              distinctCount: profile?.distinctCount,
              emptyShare: profile?.emptyShare,
              description: text(f.description) || undefined,
            };
          }),
      };
    });
  if ('pair' in scope) return { datasets: all, omitted: [] };

  const anchor = all.find((d) => d.name === scope.anchor);
  const anchorFields = new Set((anchor?.fields ?? []).map((f) => norm(f.name)));
  const stem = (name: string) => norm(name).replace(/(es|s)$/, '');
  const score = (d: RelationshipPromptDataset) => {
    const shared = d.fields.filter((f) => anchorFields.has(norm(f.name))).length;
    const named = [...anchorFields].some((f) => f.includes(stem(d.name))) || d.fields.some((f) => norm(f.name).includes(stem(scope.anchor)));
    return shared + (named ? 100 : 0);
  };
  const { included, omitted } = fitDatasets(all, formatRelationshipDataset, new Set([scope.anchor]), score, budget);
  return { datasets: included, omitted: omitted.map((d) => d.name) };
}

export interface RelationshipDraftContext {
  /** The document, with the unsaved dataset in it. */
  doc: unknown;
  scope: RelationshipScope;
  max: number;
  /** The form state; its other keys are kept. */
  form: Fragment | null;
  existing: RelationshipPromptJoin[];
  exclude: RelationshipPromptJoin[];
  /** Names other relationships have, in the document, the review list or the editor. */
  takenNames: string[];
  /** The connections of the model; one for most. */
  sources?: readonly SourceRef[];
}

/** The checked drafts of one answer; null when the answer cannot be read. */
export function finalizeRelationshipDrafts(candidate: unknown, ctx: RelationshipDraftContext): { drafts: Draft[]; dropped: Dropped[] } | null {
  const root = z.object({ relationships: z.array(z.unknown()) }).safeParse(candidate);
  if (!root.success) return null;
  const drafts: Draft[] = [];
  const dropped: Dropped[] = [];
  const existing = new Set(ctx.existing.map(joinKey));
  const excluded = new Set(ctx.exclude.map(joinKey));
  const seen = new Set<string>();
  const names = new Set(ctx.takenNames);

  for (const raw of root.data.relationships) {
    const parsed = DraftedRelationshipSchema.safeParse(raw);
    if (!parsed.success) {
      dropped.push({ what: 'relationship', reason: DROP_REASONS.unreadable });
      continue;
    }
    const r = parsed.data;
    const drop = (what: string, reason: string) => dropped.push({ what: what.slice(0, 200), reason });
    const [from, to] = [resolveDataset(ctx.doc, r.from), resolveDataset(ctx.doc, r.to)];
    if (!from || !to) {
      drop(!from ? r.from : r.to, DROP_REASONS.unknownDataset);
      continue;
    }
    const what = `${from.name} to ${to.name}`;
    if (!inScope(ctx.scope, from.name, to.name)) {
      drop(what, DROP_REASONS.outsideRequest);
      continue;
    }
    const sides = [
      { dataset: from, names: r.from_columns },
      { dataset: to, names: r.to_columns },
    ].map(({ dataset, names: wanted }) =>
      wanted.map((n) => ({ asked: `${dataset.name}.${n}`, name: fieldName(dataset, n) })),
    );
    const missing = sides.flat().find((c) => c.name === undefined);
    if (missing) {
      drop(missing.asked, DROP_REASONS.unknownField);
      continue;
    }
    const [fromColumns, toColumns] = sides.map((s) => s.map((c) => c.name as string));
    if (fromColumns.length !== toColumns.length) {
      drop(what, DROP_REASONS.columnPairs);
      continue;
    }
    const key = joinKey({ from: from.name, fromColumns, to: to.name, toColumns });
    const why = existing.has(key)
      ? DROP_REASONS.existing
      : excluded.has(key)
        ? DROP_REASONS.excluded
        : seen.has(key)
          ? DROP_REASONS.repeated
          : drafts.length >= ctx.max
            ? DROP_REASONS.tooMany
            : null;
    if (why) {
      drop(what, why);
      continue;
    }
    seen.add(key);

    const typed = text(ctx.form?.name);
    const name = typed ? freeName(typed, names) : relationshipName(from.name, to.name, fromColumns, names);
    names.add(name);
    const fragment: Fragment = {
      ...(ctx.form ? clone(ctx.form) : {}),
      name,
      from: from.name,
      to: to.name,
      from_columns: fromColumns,
      to_columns: toColumns,
    };
    if (text(r.description)) setRelationshipDescription(fragment, text(r.description));
    const current = joinOf(ctx.form);
    if (current && directedJoinKey(current) === directedJoinKey({ from: from.name, fromColumns, to: to.name, toColumns })) {
      // The same join: where it came from and what was proven about it still hold
      setKnectaValues(fragment, { cardinality: knectaValue(fragment, 'cardinality') ?? r.cardinality });
    } else {
      // What a proof or an earlier discovery said is about another join
      setKnectaValues(fragment, {
        source: 'model_suggested',
        cardinality: r.cardinality,
        column_types: undefined,
        confidence: undefined,
        overlap_ratio: undefined,
        check_status: undefined,
      });
    }
    // Where each end is read: its source, or DuckDB for a dataset whose query reads several (#676)
    const [fromPlace, toPlace] = [from, to].map((d) => datasetPlaceKey(d, ctx.sources ?? []));
    const isCrossSource = !!fromPlace && !!toPlace && fromPlace !== toPlace;
    if (isCrossSource || knectaValue(fragment, 'cross_source') !== undefined) {
      setKnectaValues(fragment, { cross_source: isCrossSource || undefined });
    }
    drafts.push({ fragment, reason: text(r.reason).slice(0, MAX_DRAFT_REASON_LENGTH) });
  }
  return { drafts, dropped };
}

function fieldName(dataset: Fragment, name: string): string | undefined {
  const fields = fieldsOf(dataset);
  return (fields.find((f) => f.name === name) ?? fields.find((f) => norm(f.name) === norm(name)))?.name;
}

/** Either direction: the side with many rows is the model's to find. A dataset joins itself only when that was asked. */
function inScope(scope: RelationshipScope, from: string, to: string): boolean {
  if ('pair' in scope) return [from, to].sort().join('\n') === [...scope.pair].sort().join('\n');
  return from !== to && (from === scope.anchor || to === scope.anchor);
}
