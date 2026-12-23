/**
 * SMS.2 (#461): the structured answer of a suggestion call and the code that
 * turns it into the response. The model proposes texts, kinds and reasons;
 * code decides what is kept: duplicates of the existing synonyms, of the raw
 * name and of each other are dropped, creative items are dropped in grounded
 * mode, the count is capped, and conflicts with other elements are flagged.
 * Pure functions.
 */
import { z } from 'zod';
import { MAX_SYNONYM_LENGTH, synonymKey } from '../agent/describe/describe-output';
import type { ModelTermIndex } from './suggestion-input';
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_REASON_LENGTH,
  Suggestion,
  SuggestionConflict,
  SuggestionKind,
  SuggestionMode,
} from './suggestion-types';

export const SuggestionItemSchema = z.object({
  text: z.string().describe('The suggested synonym or description'),
  kind: z.enum(['grounded', 'creative']).describe('grounded: supported by the evidence; creative: a plausible business term'),
  reason: z.string().describe('One short sentence: what supports it, or why it is a plausible term'),
});

/** Answer of a single-element call. */
export const SuggestionOutputSchema = z.object({
  suggestions: z.array(SuggestionItemSchema).max(40),
});

/** Answer of a bulk synonym call (SMS.4): one entry per field. */
export const BulkSynonymOutputSchema = z.object({
  fields: z
    .array(
      z.object({
        name: z.string().describe('The field name, exactly as given'),
        suggestions: z.array(SuggestionItemSchema).max(40),
      }),
    )
    .max(500),
});

export type SuggestionItem = z.infer<typeof SuggestionItemSchema>;
export type SuggestionOutput = z.infer<typeof SuggestionOutputSchema>;
export type BulkSynonymOutput = z.infer<typeof BulkSynonymOutputSchema>;

const collapse = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim();

function cleanReason(reason: unknown, kind: SuggestionKind): string {
  const r = collapse(reason).slice(0, MAX_REASON_LENGTH);
  if (r) return r;
  return kind === 'creative' ? 'A plausible business term; not shown by the evidence.' : 'Supported by the name or the evidence.';
}

/**
 * How many of each kind are kept. Grounded mode: grounded only. Creative mode:
 * grounded first; creative ones fill the free places and are guaranteed up to
 * half of `count` (rounded down, at least one when `count` > 1), so they are
 * added to grounded suggestions and never replace all of them. Pure.
 */
export function splitCount(mode: SuggestionMode, count: number, grounded: number, creative: number): { grounded: number; creative: number } {
  if (mode === 'grounded') return { grounded: Math.min(grounded, count), creative: 0 };
  const reserved = count > 1 ? Math.min(creative, Math.max(1, Math.floor(count / 2))) : 0;
  const g = Math.min(grounded, count - reserved);
  const c = Math.min(creative, count - g);
  return { grounded: g, creative: c };
}

export interface SynonymFinalizeOptions {
  mode: SuggestionMode;
  /** Most suggestions returned. */
  count: number;
  /** The element's raw name (column or table): never suggested. */
  rawName: string;
  /** Synonyms the element already has: never suggested again. */
  existing: string[];
  /** Conflict index of the model and the element the suggestions are for. */
  index?: ModelTermIndex;
  own: { kind: SuggestionConflict['kind']; key: string };
}

/** Kept synonym suggestions, grounded first, with conflicts flagged. Pure. */
export function finalizeSynonymSuggestions(items: SuggestionItem[] | undefined, opts: SynonymFinalizeOptions): Suggestion[] {
  const blocked = new Set([synonymKey(opts.rawName), ...opts.existing.map(synonymKey)]);
  const seen = new Set<string>();
  const byKind: Record<SuggestionKind, Suggestion[]> = { grounded: [], creative: [] };
  for (const item of items ?? []) {
    const kind: SuggestionKind = item?.kind === 'creative' ? 'creative' : 'grounded';
    if (opts.mode === 'grounded' && kind === 'creative') continue;
    const text = collapse(item?.text).slice(0, MAX_SYNONYM_LENGTH);
    if (!text) continue;
    const key = synonymKey(text);
    if (!key || blocked.has(key) || seen.has(key)) continue;
    seen.add(key);
    byKind[kind].push({ text, kind, reason: cleanReason(item?.reason, kind) });
  }
  return capAndFlag(byKind, opts.mode, opts.count, (s) => {
    const conflict = opts.index?.conflictFor(s.text, opts.own);
    return conflict ? { ...s, conflict } : s;
  });
}

export interface DescriptionFinalizeOptions {
  mode: SuggestionMode;
  count: number;
  /** The element's current description: never suggested again. */
  existing?: string;
}

const descriptionKey = (s: string) => collapse(s).toLowerCase().replace(/[.\s]+$/, '');

/** Kept description alternatives, grounded first. Pure. */
export function finalizeDescriptionSuggestions(items: SuggestionItem[] | undefined, opts: DescriptionFinalizeOptions): Suggestion[] {
  const seen = new Set<string>(opts.existing ? [descriptionKey(opts.existing)] : []);
  const byKind: Record<SuggestionKind, Suggestion[]> = { grounded: [], creative: [] };
  for (const item of items ?? []) {
    const kind: SuggestionKind = item?.kind === 'creative' ? 'creative' : 'grounded';
    if (opts.mode === 'grounded' && kind === 'creative') continue;
    const text = collapse(item?.text).slice(0, MAX_DESCRIPTION_LENGTH);
    if (!text) continue;
    const key = descriptionKey(text);
    if (seen.has(key)) continue;
    seen.add(key);
    byKind[kind].push({ text, kind, reason: cleanReason(item?.reason, kind) });
  }
  return capAndFlag(byKind, opts.mode, opts.count, (s) => s);
}

function capAndFlag(
  byKind: Record<SuggestionKind, Suggestion[]>,
  mode: SuggestionMode,
  count: number,
  flag: (s: Suggestion) => Suggestion,
): Suggestion[] {
  const n = splitCount(mode, count, byKind.grounded.length, byKind.creative.length);
  return [...byKind.grounded.slice(0, n.grounded), ...byKind.creative.slice(0, n.creative)].map(flag);
}
