/**
 * The business search as it was before #713: every candidate of the layer
 * built at once from concepts with their relationships nested, then ranked.
 * Kept as the expected result of the paged search; only `conceptKind` (#851),
 * which a result now carries, was added.
 */
import { relationshipEmbeddingText } from '../../src/ontologies/business/business-projection-plan';
import { knectaAnnotations } from '../../src/ontologies/business/business-validator';
import {
  candidateId,
  scoreCandidate,
  type BusinessSearchCandidate,
  type BusinessSearchMatch,
  type BusinessSearchResult,
  type VectorHit,
} from '../../src/ontologies/business/business-search-ranking';
import type { RelationshipDocument } from '../../src/ontologies/business/business.types';
import type { BusinessSearchType } from '../../src/ontologies/business/dto/business-search.dto';
import { RRF_K, reciprocalRankFusion } from '../../src/ontologies/grounding/fusion';
import { questionTerms } from '../../src/ontologies/grounding/lexical';

const SNIPPET_CHARS = 200;
const TITLE_CHARS = 120;
const MAX_RRF = 2 / (RRF_K + 1);

interface GraphRead {
  metrics: Array<{ name: string; description: string | null; synonyms: string[]; concepts: string[] }>;
}

function truncate(text: string | null | undefined, max: number): string | null {
  if (!text) return null;
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

function humanize(s: string): string {
  return s.replace(/_+/g, ' ').trim();
}

interface LexicalScore {
  id: string;
  score: number;
  matchedBy: Exclude<BusinessSearchMatch, 'meaning'>;
}

export interface NestedConceptRow {
  name: string;
  type: 'entity' | 'value';
  displayName: string | null;
  domain: string | null;
  description: string | null;
  synonyms: string[];
  requires: string[];
  relationships: Array<{
    name: string;
    description: string | null;
    verbalizes: string[];
    requires: string[];
    annotations: unknown;
  }>;
}

/** Build the searchable candidates of the requested types. Pure. */
export function buildCandidates(
  types: ReadonlySet<BusinessSearchType>,
  concepts: NestedConceptRow[],
  modelRequires: string[],
  metrics: GraphRead['metrics']
): BusinessSearchCandidate[] {
  const out: BusinessSearchCandidate[] = [];
  const known = new Set(concepts.map((c) => c.name));
  const displayNames = new Map(concepts.map((c) => [c.name, c.displayName ?? c.name]));
  const titleOf = (name: string) => displayNames.get(name) ?? name;

  for (const c of concepts) {
    const title = c.displayName ?? c.name;
    if (types.has('concept')) {
      out.push({
        type: 'concept',
        key: c.name,
        title,
        subtitle: [c.type === 'value' ? 'Value type' : 'Entity', c.domain]
          .filter(Boolean)
          .join(' · '),
        snippet: truncate(c.description, SNIPPET_CHARS),
        concept: c.name,
        conceptKind: c.type,
        nameTerms: [c.name, ...(c.displayName ? [c.displayName] : [])],
        synonymTerms: c.synonyms ?? [],
        sentenceTerms: [],
      });
    }
    for (const rel of c.relationships ?? []) {
      const key = `${c.name}.${rel.name}`;
      const sentences = (rel.verbalizes ?? [])
        .map((v) =>
          relationshipEmbeddingText({ verbalizes: [v] } as RelationshipDocument, displayNames)
        )
        .filter((s) => s.trim().length > 0);
      if (types.has('relationship')) {
        out.push({
          type: 'relationship',
          key,
          title: truncate(sentences[0], TITLE_CHARS) ?? `${title} ${humanize(rel.name)}`,
          subtitle: `${title} · ${humanize(rel.name)}`,
          snippet:
            truncate(rel.description, SNIPPET_CHARS) ??
            truncate(sentences.slice(1).join('; '), SNIPPET_CHARS),
          // The concept that plays the first role: the owner.
          concept: c.name,
          nameTerms: [rel.name],
          synonymTerms: knectaAnnotations({ annotations: rel.annotations }).synonyms,
          sentenceTerms: sentences,
        });
      }
      if (types.has('rule')) {
        (rel.requires ?? []).forEach((rule, i) =>
          out.push(
            ruleCandidate(
              `${key}#${i + 1}`,
              rule,
              c.name,
              `Rule of ${title} · ${humanize(rel.name)}`
            )
          )
        );
      }
    }
    if (types.has('rule')) {
      (c.requires ?? []).forEach((rule, i) =>
        out.push(ruleCandidate(`${c.name}#${i + 1}`, rule, c.name, `Rule of ${title}`))
      );
    }
  }

  if (types.has('rule')) {
    modelRequires.forEach((rule, i) =>
      out.push(ruleCandidate(`#${i + 1}`, rule, null, 'Ontology rule'))
    );
  }

  if (types.has('kpi')) {
    for (const m of metrics) {
      out.push({
        type: 'kpi',
        key: m.name,
        title: m.name,
        subtitle: 'KPI',
        snippet: truncate(m.description, SNIPPET_CHARS),
        concept: m.concepts.find((n) => known.has(n)) ?? null,
        nameTerms: [m.name],
        synonymTerms: m.synonyms,
        sentenceTerms: [],
      });
    }
  }
  return out;
}

function ruleCandidate(
  key: string,
  rule: string,
  owner: string | null,
  subtitle: string
): BusinessSearchCandidate {
  return {
    type: 'rule',
    key,
    title: truncate(rule, TITLE_CHARS) ?? key,
    subtitle,
    snippet: truncate(rule, SNIPPET_CHARS),
    concept: owner,
    nameTerms: [],
    synonymTerms: [],
    sentenceTerms: [rule],
  };
}

/**
 * Rank candidates for a query: lexical ranking over names, synonyms and
 * sentences, fused with the vector ranking (ids not among the candidates are
 * dropped). Returns at most `limit` results, best first.
 */
export function rankBusinessSearch(
  query: string,
  candidates: BusinessSearchCandidate[],
  vectorHits: VectorHit[],
  limit: number,
): BusinessSearchResult[] {
  const q = questionTerms(query);
  const byId = new Map(candidates.map((c) => [candidateId(c.type, c.key), c]));

  const lexical: LexicalScore[] = [];
  for (const c of candidates) {
    const s = scoreCandidate(q, c);
    if (s) lexical.push(s);
  }
  lexical.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const lexicalMatch = new Map(lexical.map((l) => [l.id, l.matchedBy]));

  const vector = [...vectorHits]
    .filter((h) => byId.has(h.id))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((h) => h.id);

  const fused = reciprocalRankFusion(vector, lexical.map((l) => l.id));
  return fused.slice(0, limit).map((hit) => {
    const c = byId.get(hit.key)!;
    return {
      type: c.type,
      key: c.key,
      title: c.title,
      subtitle: c.subtitle,
      snippet: c.snippet,
      score: Math.round((hit.score / MAX_RRF) * 10_000) / 10_000,
      matchedBy: lexicalMatch.get(hit.key) ?? 'meaning',
      concept: c.concept,
      ...(c.conceptKind ? { conceptKind: c.conceptKind } : {}),
    };
  });
}
