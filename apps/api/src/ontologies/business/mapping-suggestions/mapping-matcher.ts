/**
 * Which table, fields and declared relationships of a semantic model fit the
 * concepts that have no data yet (BF.9, #1236). Pure and deterministic: names,
 * other names, descriptions, value kinds, keys and declared relationships, and
 * similarities of stored embeddings when the caller has them. It reads no data
 * value and calls no model.
 *
 * `strong` needs every one of these; anything less is `check`, and no evidence
 * is `none` (docs/specs/BUSINESS-FIRST-ONTOLOGY.md, "Connecting data"):
 * - a table: a name of the concept is a name of the table, the table has a
 *   declared key, the attributes that identify the concept are that key, at
 *   least half of the attributes have a field that fits, no field has a wrong
 *   value kind, and no other table and no other concept comes close;
 * - a field: a name is the same, or both are the only key; the value kind fits;
 *   one field only;
 * - a relationship: exactly one is declared between the two tables, and both
 *   tables are strong or already connected.
 */
import { BUILT_IN_VALUE_TYPES, type ConceptDocument, type ConceptMapping, type RelationshipDocument } from '../business.types';
import {
  builtInFor,
  chooseKey,
  humanize,
  mappingFieldRefs,
  readModel,
  relationshipsBy,
  spelledAs,
  type Dataset,
  type Relationship,
} from '../business-seed';
import { classifyRelationship, knectaAnnotations } from '../business-validator';
import { isCommonName, isIdentifierName, isWithin, keyOf, tableTokensOf, tokensOf, withoutPrefix } from './name-match';

export type MatchStrength = 'strong' | 'check' | 'none';

export const DATASET_REASONS = [
  'same_name',
  'other_name',
  'similar_name',
  'meaning',
  'fields_fit',
  'few_fields',
  'no_key',
  'identifier_not_found',
  'value_kind_differs',
  'similar_table',
  'wanted_by_another',
  'already_connected',
  'no_evidence',
] as const;
export const ATTRIBUTE_REASONS = [
  'same_name',
  'other_name',
  'key',
  'similar_name',
  'description',
  'meaning',
  'value_kind_differs',
  'similar_field',
  'no_field',
] as const;
export const RELATIONSHIP_REASONS = [
  'declared',
  'several_declared',
  'table_not_sure',
  'not_declared',
  'target_has_no_table',
  'not_between_two_concepts',
] as const;
export type DatasetReason = (typeof DATASET_REASONS)[number];
export type AttributeReason = (typeof ATTRIBUTE_REASONS)[number];
export type RelationshipReason = (typeof RELATIONSHIP_REASONS)[number];

export interface AttributeSuggestion {
  attribute: string;
  displayName: string;
  field: string | null;
  strength: MatchStrength;
  reasons: AttributeReason[];
}

export interface RelationshipSuggestion {
  name: string;
  verb: string;
  /** The concept it leads to. */
  concept: string;
  semanticRelationship: string | null;
  strength: MatchStrength;
  reasons: RelationshipReason[];
}

export interface DatasetAlternative {
  dataset: string;
  strength: MatchStrength;
  reasons: DatasetReason[];
}

export interface DatasetSuggestion extends DatasetAlternative {
  attributes: AttributeSuggestion[];
  relationships: RelationshipSuggestion[];
}

export interface ConceptSuggestion {
  concept: string;
  displayName: string;
  suggestion: DatasetSuggestion | null;
  alternatives: DatasetAlternative[];
}

/** Similarities (0 to 1) of stored embeddings; one that is absent counts for nothing. */
export interface Similarities {
  /** Concept → dataset (lower-cased) → similarity. */
  datasets?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** Value type → `dataset.field` (lower-cased) → similarity. */
  fields?: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

export interface MatchInput {
  semanticModel: unknown;
  concepts: ConceptDocument[];
  mappings: ConceptMapping[];
  /** The concepts to answer for, without a mapping. */
  names: readonly string[];
  /** The table a person picked for a concept. */
  choices?: ReadonlyMap<string, string>;
  similarities?: Similarities;
}

/** Similarity from which meaning alone is worth showing. It is never `strong`. */
export const MEANING_MIN = 0.85;
const MAX_ALTERNATIVES = 3;
/** Share of the attributes that need a field before a table is `strong`. */
const MIN_FIT = 0.5;
/** Fields that must fit, by a name that is not a common one, before a table without a similar name is shown. */
const MIN_FIELDS_WITHOUT_NAME = 2;

interface Name {
  tokens: string[];
  key: string;
  /** False for a synonym. */
  main: boolean;
}

interface FieldInfo {
  name: string;
  position: number;
  names: Name[];
  description: Set<string>;
  kind: Kind | null;
}

interface TableInfo {
  dataset: Dataset;
  position: number;
  names: Name[];
  /** Lower-cased names of the key fields. */
  key: string[];
  /** `primary_key` or `unique_keys` names it. */
  declaredKey: boolean;
  fields: FieldInfo[];
  /** Key of the words of a name → fields, for a quick look. */
  byName: Map<string, FieldInfo[]>;
}

type Kind = 'boolean' | 'date' | 'number' | 'text';
const KIND: Record<(typeof BUILT_IN_VALUE_TYPES)[number], Kind> = {
  Boolean: 'boolean', Date: 'date', DateTime: 'date', Decimal: 'number', Float: 'number', Integer: 'number', String: 'text',
};

interface AttributeInfo {
  name: string;
  displayName: string;
  valueType: string;
  names: Name[];
  kind: Kind | null;
  identifies: boolean;
}

interface ConceptInfo {
  document: ConceptDocument;
  displayName: string;
  names: Name[];
  attributes: AttributeInfo[];
}

/** What a concept and a table have in common, before other concepts and tables are looked at. */
interface Candidate {
  table: TableInfo;
  score: number;
  /** The table's name is one of the concept. */
  named: boolean;
  /** Every word of a name of the concept is in the name of the table. */
  nameWithin: boolean;
  fit: number;
  strong: boolean;
  reasons: DatasetReason[];
  attributes: AttributeSuggestion[];
}

const nameList = (main: Array<string | undefined>, others: string[], split: (s: string) => string[] = tokensOf): Name[] => {
  const out: Name[] = [];
  const seen = new Set<string>();
  const add = (value: string | undefined, isMain: boolean) => {
    if (!value) return;
    const tokens = split(value);
    const key = keyOf(tokens);
    if (tokens.length === 0 || seen.has(key)) return;
    seen.add(key);
    out.push({ tokens, key, main: isMain });
  };
  for (const m of main) add(m, true);
  for (const o of others) add(o, false);
  return out;
};

const lc = (s: string) => s.toLowerCase();

export class MappingMatcher {
  private readonly tables: TableInfo[];
  private readonly tableByName: Map<string, TableInfo>;
  /** Word of a table name → tables. */
  private readonly tablesByWord = new Map<string, Set<TableInfo>>();
  private readonly relationships: Relationship[];
  private readonly conceptByName: Map<string, ConceptDocument>;
  /** Concept with a mapping → the tables (lower-cased) that hold its objects. */
  private readonly connected = new Map<string, string[]>();
  private readonly connectedTables = new Set<string>();
  private readonly infos = new Map<string, ConceptInfo>();

  constructor(private readonly input: MatchInput) {
    const model = readModel(input.semanticModel);
    this.relationships = model.relationships;
    const into = relationshipsBy('to', model.relationships);
    this.tables = model.datasets.map((d, position) => tableInfo(d, position, into.get(lc(d.name)) ?? []));
    this.tableByName = new Map(this.tables.map((t) => [lc(t.dataset.name), t]));
    for (const table of this.tables) {
      for (const n of table.names) {
        for (const word of n.tokens) {
          const list = this.tablesByWord.get(word) ?? new Set();
          this.tablesByWord.set(word, list.add(table));
        }
      }
    }
    this.conceptByName = new Map(input.concepts.map((c) => [c.name, c]));
    for (const m of input.mappings) {
      const datasets = [...new Set(mappingFieldRefs(m, 'object').map((r) => lc(r.dataset)))];
      this.connected.set(m.concept, datasets);
      for (const d of datasets) this.connectedTables.add(d);
    }
  }

  /** Whether the semantic model has the dataset, by its name in any letter case. */
  hasDataset(name: string): boolean {
    return this.tableByName.has(lc(name));
  }

  match(): ConceptSuggestion[] {
    const claims = this.claims();
    const best = new Map<string, Candidate | null>();
    const suggestionOf = (name: string): Candidate | null => {
      const known = best.get(name);
      if (known !== undefined) return known;
      const chosen = this.chosen(name);
      const found = chosen ?? this.ranked(name)[0] ?? null;
      const settled = found && this.settle(name, found, claims, chosen ? [] : this.ranked(name));
      best.set(name, settled);
      return settled;
    };
    return this.input.names.map((name) => {
      const info = this.infoOf(name);
      const suggestion = suggestionOf(name);
      const others = this.ranked(name).filter((c) => c.table !== suggestion?.table);
      return {
        concept: name,
        displayName: info.displayName,
        suggestion: suggestion && {
          ...alternativeOf(suggestion),
          attributes: suggestion.attributes,
          relationships: this.relationshipsOf(name, suggestion, suggestionOf),
        },
        alternatives: others.slice(0, MAX_ALTERNATIVES).map((c) => alternativeOf(this.settle(name, { ...c, strong: false }, claims, []))),
      };
    });
  }

  /** The concepts that want each table by its name, of the whole layer and not only of this page. */
  private claims(): Map<TableInfo, Set<string>> {
    const claims = new Map<TableInfo, Set<string>>();
    const add = (table: TableInfo, concept: string) => claims.set(table, (claims.get(table) ?? new Set()).add(concept));
    for (const c of this.input.concepts) {
      if (!canConnect(c) || this.connected.has(c.name)) continue;
      const chosen = this.input.choices?.get(c.name);
      const table = chosen === undefined ? undefined : this.tableByName.get(lc(chosen));
      if (table) add(table, c.name);
      else for (const t of this.namedTables(this.infoOf(c.name)).named) add(t, c.name);
    }
    return claims;
  }

  private chosen(name: string): Candidate | null {
    const table = this.tableByName.get(lc(this.input.choices?.get(name) ?? ''));
    return table ? this.compare(this.infoOf(name), table) : null;
  }

  /** The last word on a candidate: what other tables and other concepts make of it. */
  private settle(name: string, candidate: Candidate, claims: Map<TableInfo, Set<string>>, ranked: Candidate[]): Candidate {
    const reasons = [...candidate.reasons];
    let strong = candidate.strong;
    const doubt = (reason: DatasetReason) => {
      strong = false;
      reasons.push(reason);
    };
    const similar = ranked.some((o) => o.table !== candidate.table && (o.named || (o.nameWithin && o.fit >= candidate.fit)));
    if (similar) doubt('similar_table');
    if ([...(claims.get(candidate.table) ?? [])].some((c) => c !== name)) doubt('wanted_by_another');
    if (this.connectedTables.has(lc(candidate.table.dataset.name))) doubt('already_connected');
    return { ...candidate, strong, reasons };
  }

  private readonly rankings = new Map<string, Candidate[]>();

  /** Every table with some evidence for the concept, best first. */
  private ranked(name: string): Candidate[] {
    const known = this.rankings.get(name);
    if (known) return known;
    const info = this.infoOf(name);
    const { named, similar } = this.namedTables(info);
    const meaning = this.input.similarities?.datasets?.get(name);
    const telling = new Set([...named, ...similar]);
    for (const [dataset, score] of meaning ?? []) {
      const table = this.tableByName.get(dataset);
      if (table && score >= MEANING_MIN) telling.add(table);
    }
    const out = [...telling, ...this.byFieldsAlone(info, telling)].map((table) => this.compare(info, table));
    out.sort((a, b) => b.score - a.score || a.table.position - b.table.position);
    this.rankings.set(name, out);
    return out;
  }

  /** The tables whose name is a name of the concept, and those that share its words. */
  private namedTables(info: ConceptInfo): { named: Set<TableInfo>; similar: Set<TableInfo> } {
    const named = new Set<TableInfo>();
    const similar = new Set<TableInfo>();
    for (const n of info.names) {
      for (const word of n.tokens) {
        for (const table of this.tablesByWord.get(word) ?? []) {
          const how = nameEvidence(info.names, table.names);
          if (how.exact) named.add(table);
          else if (how.within) similar.add(table);
        }
      }
    }
    return { named, similar };
  }

  /** The tables whose name says nothing but whose fields have the exact names of the attributes: the few best. */
  private byFieldsAlone(info: ConceptInfo, known: ReadonlySet<TableInfo>): TableInfo[] {
    if (info.attributes.length < MIN_FIELDS_WITHOUT_NAME) return [];
    const found: Array<{ table: TableInfo; count: number }> = [];
    for (const table of this.tables) {
      if (known.has(table)) continue;
      let count = 0;
      let telling = 0;
      for (const a of info.attributes) {
        const hit = a.names.find((n) => table.byName.has(n.key));
        if (!hit) continue;
        count += 1;
        if (!isCommonName(hit.tokens)) telling += 1;
      }
      if (telling >= MIN_FIELDS_WITHOUT_NAME && count / info.attributes.length >= MIN_FIT) found.push({ table, count });
    }
    // Stable, so equals stay in the order of the document
    return found.sort((a, b) => b.count - a.count).slice(0, MAX_ALTERNATIVES + 1).map((f) => f.table);
  }

  private compare(info: ConceptInfo, table: TableInfo): Candidate {
    const name = nameEvidence(info.names, table.names);
    const meaning = this.input.similarities?.datasets?.get(info.document.name)?.get(lc(table.dataset.name)) ?? 0;
    const attributes = matchAttributes(info, table, this.input.similarities?.fields);
    // A field found by meaning alone is worth a look, not a vote for the table
    const fitting = attributes.filter((a) => a.field !== null && !a.reasons.includes('value_kind_differs') && !(a.reasons.length === 1 && a.reasons[0] === 'meaning'));
    const fit = info.attributes.length === 0 ? 0 : fitting.length / info.attributes.length;

    // An identifier fits the key of any table, so it needs company
    const fieldsFit = fit >= MIN_FIT && (info.attributes.length === 1 || fitting.some((a) => !a.reasons.includes('key')));

    const reasons: DatasetReason[] = [];
    if (name.exact) reasons.push(name.main ? 'same_name' : 'other_name');
    else if (name.within) reasons.push('similar_name');
    if (meaning >= MEANING_MIN) reasons.push('meaning');
    if (fieldsFit) reasons.push('fields_fit');
    if (reasons.length === 0) reasons.push('no_evidence');

    const doubts: DatasetReason[] = [];
    if (!fieldsFit) doubts.push('few_fields');
    if (!table.declaredKey) doubts.push('no_key');
    const identifying = attributes.filter((a) => info.attributes.find((x) => x.name === a.attribute)?.identifies);
    if (table.declaredKey && identifying.length > 0) {
      const fields = identifying.map((a) => (a.field === null ? null : lc(a.field)));
      const isKey = fields.length === table.key.length && fields.every((f) => f !== null && table.key.includes(f));
      if (!isKey) doubts.push('identifier_not_found');
    }
    if (attributes.some((a) => a.reasons.includes('value_kind_differs'))) doubts.push('value_kind_differs');

    return {
      table,
      score: (name.exact ? 100 : name.within ? 50 : 0) + fit * 40 + (meaning >= MEANING_MIN ? meaning * 9 : 0),
      named: name.exact,
      nameWithin: name.within,
      fit,
      strong: name.exact && doubts.length === 0,
      reasons: reasons[0] === 'no_evidence' ? reasons : [...reasons, ...doubts],
      attributes,
    };
  }

  private relationshipsOf(concept: string, own: Candidate, suggestionOf: (name: string) => Candidate | null): RelationshipSuggestion[] {
    const document = this.conceptByName.get(concept) as ConceptDocument;
    return linksToConnect(document, this.conceptByName).map((rel) => {
      const target = rel.roles?.[0]?.concept ?? '';
      const base = { name: rel.name, verb: verbOf(rel), concept: target };
      const none = (reason: RelationshipReason): RelationshipSuggestion => ({ ...base, semanticRelationship: null, strength: 'none', reasons: [reason] });
      if ((rel.roles ?? []).length !== 1) return none('not_between_two_concepts');

      const connected = this.connected.get(target);
      const targetDocument = this.conceptByName.get(target);
      const suggested = connected || !targetDocument || !canConnect(targetDocument) ? null : target === concept ? own : suggestionOf(target);
      const tables = connected ?? (suggested && suggested.reasons[0] !== 'no_evidence' ? [lc(suggested.table.dataset.name)] : []);
      if (tables.length === 0) return none('target_has_no_table');

      const declared = tables.flatMap((t) => declaredBetween(this.relationships, own.table.dataset.name, t)).filter((r) => this.isUsable(r));
      if (declared.length === 0) return none('not_declared');
      const reasons: RelationshipReason[] = ['declared'];
      if (declared.length > 1) reasons.push('several_declared');
      if (!own.strong || !(connected?.length === 1 || suggested?.strong)) reasons.push('table_not_sure');
      return {
        ...base,
        semanticRelationship: closestByName(declared, rel).name,
        strength: reasons.length === 1 ? 'strong' : 'check',
        reasons,
      };
    });
  }

  /** Whether each column of the relationship is a field, so that a mapping can name it. */
  private isUsable(r: Relationship): boolean {
    return columnPairs(r, this.tableByName.get(lc(r.from))?.dataset, this.tableByName.get(lc(r.to))?.dataset) !== null;
  }

  private infoOf(name: string): ConceptInfo {
    const known = this.infos.get(name);
    if (known) return known;
    const info = conceptInfo(this.conceptByName.get(name) as ConceptDocument, this.conceptByName);
    this.infos.set(name, info);
    return info;
  }
}

const alternativeOf = (c: Candidate): DatasetAlternative => ({
  dataset: c.table.dataset.name,
  strength: c.strong ? 'strong' : c.reasons[0] === 'no_evidence' ? 'none' : 'check',
  reasons: c.reasons,
});

/** Suggestions for the concepts of `input.names`. */
export const matchConcepts = (input: MatchInput): ConceptSuggestion[] => new MappingMatcher(input).match();

// ---------------------------------------------------------------------------
// Rules that the mapping builder shares
// ---------------------------------------------------------------------------

/** An entity concept whose objects come from data: a value type and a calculated concept have no table. */
export const canConnect = (c: ConceptDocument): boolean => c.type === 'EntityType' && (c.derived_by ?? []).length === 0;

type ConceptsByName = ReadonlyMap<string, Pick<ConceptDocument, 'type'>>;

const isCalculated = (r: RelationshipDocument) => (r.derived_by ?? []).length > 0;

/** The attributes a field can hold: one value each, not calculated. */
export const attributesToConnect = (c: ConceptDocument, concepts: ConceptsByName): RelationshipDocument[] =>
  (c.relationships ?? []).filter((r) => (r.roles ?? []).length === 1 && !isCalculated(r) && classifyRelationship(r, concepts) === 'attribute');

export const linksToConnect = (c: ConceptDocument, concepts: ConceptsByName): RelationshipDocument[] =>
  (c.relationships ?? []).filter((r) => !isCalculated(r) && classifyRelationship(r, concepts) === 'link');

/** The declared relationships between two datasets, in either direction, in document order. */
export function declaredBetween(relationships: Relationship[], a: string, b: string): Relationship[] {
  const [x, y] = [lc(a), lc(b)];
  return relationships.filter((r) => (lc(r.from) === x && lc(r.to) === y) || (lc(r.from) === y && lc(r.to) === x));
}

/** The columns of a declared relationship as its datasets spell their fields, or null when one is not a field. */
export function columnPairs(r: Relationship, from: Dataset | undefined, to: Dataset | undefined): Array<{ from: string; to: string }> | null {
  if (!from || !to || r.fromColumns.length === 0 || r.fromColumns.length !== r.toColumns.length) return null;
  const [fromFields, toFields] = [from, to].map((d) => d.fields.map((f) => f.name));
  const pairs = r.fromColumns.map((c, i) => ({ from: spelledAs(c, fromFields), to: spelledAs(r.toColumns[i], toFields) }));
  return pairs.every((p): p is { from: string; to: string } => p.from !== undefined && p.to !== undefined) ? pairs : null;
}

// ---------------------------------------------------------------------------
// Reading both sides
// ---------------------------------------------------------------------------

function tableInfo(dataset: Dataset, position: number, into: Relationship[]): TableInfo {
  const names = nameList([dataset.name, dataset.label], dataset.synonyms, tableTokensOf);
  const { key, keySource } = chooseKey(dataset, into);
  const owner = names.map((n) => n.tokens);
  const fields = dataset.fields.map((f, i): FieldInfo => ({
    name: f.name,
    position: i,
    names: nameList([f.name, f.label], f.synonyms, (s) => withoutPrefix(tokensOf(s), owner)),
    description: new Set(f.description ? tokensOf(f.description) : []),
    kind: f.dataType ? KIND[builtInFor(f.dataType)] : null,
  }));
  const byName = new Map<string, FieldInfo[]>();
  for (const f of fields) for (const n of f.names) byName.set(n.key, [...(byName.get(n.key) ?? []), f]);
  return { dataset, position, names, key: key.map(lc), declaredKey: keySource === 'primary_key' || keySource === 'unique_key', fields, byName };
}

function conceptInfo(document: ConceptDocument, concepts: ReadonlyMap<string, ConceptDocument>): ConceptInfo {
  const { displayName, synonyms } = knectaAnnotations(document);
  const names = nameList([displayName, document.name], synonyms, tableTokensOf);
  const owner = names.map((n) => n.tokens);
  const identifying = new Set(document.identify_by ?? []);
  const attributes = attributesToConnect(document, concepts).map((rel): AttributeInfo => {
    const valueType = rel.roles?.[0]?.concept ?? '';
    const value = concepts.get(valueType);
    const own = knectaAnnotations(rel);
    const its = knectaAnnotations(value);
    return {
      name: rel.name,
      displayName: own.displayName ?? its.displayName ?? humanize(rel.name),
      valueType,
      names: nameList([rel.name, own.displayName, its.displayName, value && valueType], [...own.synonyms, ...its.synonyms], (s) =>
        withoutPrefix(tokensOf(s), owner),
      ),
      kind: kindOf(valueType, concepts),
      identifies: identifying.has(rel.name),
    };
  });
  return { document, displayName: displayName ?? humanize(document.name.replace(/([a-z0-9])([A-Z])/g, '$1 $2')), names, attributes };
}

function kindOf(valueType: string, concepts: ReadonlyMap<string, ConceptDocument>): Kind | null {
  const seen = new Set<string>();
  let queue = [valueType];
  while (queue.length > 0) {
    const next: string[] = [];
    for (const name of queue) {
      if (Object.prototype.hasOwnProperty.call(KIND, name)) return KIND[name as keyof typeof KIND];
      if (seen.has(name)) continue;
      seen.add(name);
      next.push(...(concepts.get(name)?.extends ?? []));
    }
    queue = next;
  }
  return null;
}

/** `{Supplier} holds {Contract}` → holds; the name of the relationship when its sentence has no such middle. */
function verbOf(rel: RelationshipDocument): string {
  const middle = /\{[^}]*\}([^{}]*)\{[^}]*\}/.exec(rel.verbalizes?.[0] ?? '')?.[1].trim();
  return middle || humanize(rel.name).toLowerCase();
}

// ---------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------

function nameEvidence(concept: Name[], table: Name[]): { exact: boolean; main: boolean; within: boolean } {
  let exact = false;
  let main = false;
  let within = false;
  for (const c of concept) {
    for (const t of table) {
      if (c.key === t.key) {
        exact = true;
        main ||= c.main && t.main;
      }
      within ||= isWithin(c.tokens, new Set(t.tokens)) || (!isCommonName(t.tokens) && isWithin(t.tokens, new Set(c.tokens)));
    }
  }
  return { exact, main, within };
}

interface Hit {
  attribute: AttributeInfo;
  field: FieldInfo;
  score: number;
  reasons: AttributeReason[];
}

function matchAttributes(info: ConceptInfo, table: TableInfo, similarities: Similarities['fields']): AttributeSuggestion[] {
  const owner = info.names.map((n) => n.tokens);
  // `vendor_no` of a table that is not named after vendors still starts with a name of the concept
  const fields = table.fields.map((f) => ({ ...f, names: f.names.map((n) => {
      const tokens = withoutPrefix(n.tokens, owner);
      return tokens === n.tokens ? n : { ...n, tokens, key: keyOf(tokens) };
    }) }));
  const soleKey = info.attributes.filter((a) => a.identifies).length === 1 && table.key.length === 1;
  const hits: Hit[] = [];
  for (const attribute of info.attributes) {
    const near = similarities?.get(attribute.valueType);
    for (const field of fields) {
      const isKey = soleKey && attribute.identifies && lc(field.name) === table.key[0] && table.declaredKey;
      const hit = compareField(attribute, field, isKey, near?.get(`${lc(table.dataset.name)}.${lc(field.name)}`) ?? 0);
      if (hit) hits.push({ attribute, field, ...hit });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.field.position - b.field.position);

  // Best pairs first: a field goes to one attribute only
  const taken = new Set<string>();
  const chosen = new Map<string, Hit>();
  for (const hit of hits) {
    if (chosen.has(hit.attribute.name) || taken.has(hit.field.name)) continue;
    chosen.set(hit.attribute.name, hit);
    taken.add(hit.field.name);
  }
  return info.attributes.map((attribute): AttributeSuggestion => {
    const base = { attribute: attribute.name, displayName: attribute.displayName };
    const hit = chosen.get(attribute.name);
    if (!hit) return { ...base, field: null, strength: 'none', reasons: ['no_field'] };
    const tie = hits.some((o) => o !== hit && o.score === hit.score && (o.attribute === attribute) !== (o.field === hit.field));
    const reasons: AttributeReason[] = tie ? [...hit.reasons, 'similar_field'] : hit.reasons;
    return { ...base, field: hit.field.name, strength: hit.score >= SURE && !tie ? 'strong' : 'check', reasons };
  });
}

/** Score from which a field is `strong`. */
const SURE = 80;

function compareField(a: AttributeInfo, f: FieldInfo, isKey: boolean, similarity: number): { score: number; reasons: AttributeReason[] } | null {
  let exact = false;
  let main = false;
  let near = false;
  let identifier = false;
  for (const x of a.names) {
    for (const y of f.names) {
      if (x.key === y.key) {
        exact = true;
        main ||= x.main && y.main;
      } else if (isIdentifierName(x.tokens) && isIdentifierName(y.tokens)) {
        identifier = true;
      } else {
        near ||= nearName(x.tokens, y.tokens);
      }
    }
  }
  const described = a.names.some((n) => n.main && !isCommonName(n.tokens) && isWithin(n.tokens, f.description));
  const meaning = similarity >= MEANING_MIN;

  const reasons: AttributeReason[] = [];
  let score = 0;
  if (isKey && (exact || identifier)) {
    reasons.push('key');
    score = 100;
  }
  if (exact) {
    reasons.push(main ? 'same_name' : 'other_name');
    score = Math.max(score, main ? 95 : 90);
  }
  if (score === 0) {
    if (described) reasons.push('description');
    if (near) reasons.push('similar_name');
    if (isKey) reasons.push('key');
    if (meaning) reasons.push('meaning');
    if (reasons.length === 0) return null;
    score = (described ? 40 : 0) + (near ? 25 : 0) + (isKey ? 10 : 0) + (meaning ? similarity * 9 : 0);
  }
  if (kindDiffers(a, f, isKey || identifier)) {
    // A name that is the same but holds something else is worth a warning; anything less is no match
    if (!exact && !isKey) return null;
    return { score: Math.min(score, SURE - 1), reasons: [...reasons, 'value_kind_differs'] };
  }
  return { score, reasons };
}

/** One name holds every word of the other, and the words they share say something. */
function nearName(x: string[], y: string[]): boolean {
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return !isCommonName(short) && isWithin(short, new Set(long));
}

/** An unknown kind differs from nothing. A number is a usual way to keep an identifier that people call a text. */
function kindDiffers(a: AttributeInfo, f: FieldInfo, identifier: boolean): boolean {
  if (a.kind === null || f.kind === null || a.kind === f.kind) return false;
  return !(identifier && [a.kind, f.kind].every((k) => k === 'text' || k === 'number'));
}

/** The declared relationship whose name shares most words with the business one; the first of equals. */
function closestByName(declared: Relationship[], rel: RelationshipDocument): Relationship {
  const wanted = new Set([...tokensOf(rel.name), ...tokensOf(verbOf(rel))]);
  const shared = (r: Relationship) => [r.name, ...r.fromColumns].flatMap(tokensOf).filter((t) => wanted.has(t)).length;
  return declared.reduce((best, r) => (shared(r) > shared(best) ? r : best));
}
