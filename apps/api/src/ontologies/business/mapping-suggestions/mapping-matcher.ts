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
 *   declared key, the concept has attributes that identify it and they are that
 *   key, at least half of the attributes have a field that fits, no field has a
 *   wrong value kind, and no other table and no other concept comes close;
 * - a field: a name is the same, or both are the only key; the value kind fits;
 *   one field only;
 * - a relationship: exactly one is declared between the two tables, no other
 *   relationship of the concept gets it, both tables are strong or already
 *   connected, and the concept is not its own target.
 * A guess (`inv` for invoice, the name of a value type that several attributes
 * share) never counts as the same name.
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
import { runToEnd, type Steps } from '../../../common/utils/yield-to-event-loop';
import { isCommonName, isIdentifierName, isWithin, keyOf, readingsOf, tokensOf, withoutPrefix, withoutTableWords } from './name-match';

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
  'shared_declared',
  'to_itself',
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
}

/** Similarity from which meaning alone is worth showing. It is never `strong`. */
export const MEANING_MIN = 0.85;
const MAX_ALTERNATIVES = 3;
/** Share of the attributes that need a field before a table is `strong`. */
const MIN_FIT = 0.5;
/** Fields that must fit, by a name that is not a common one, before a table without a similar name is shown. */
const MIN_FIELDS_WITHOUT_NAME = 2;
/** Tables compared field by field for one concept: the same name first, then the most fields with the name of an attribute. */
export const MAX_COMPARED_TABLES = 20;

interface Name {
  tokens: string[];
  key: string;
  /** False for a synonym. */
  main: boolean;
  /** False for a guess: it can make a name similar, never the same. */
  sure: boolean;
  /** Words that are read from an ambiguous short form. */
  guessed: string[];
  words: ReadonlySet<string>;
  common: boolean;
  identifier: boolean;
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
  /** The names of the fields, for a quick look; no guesses. */
  byName: ReadonlySet<string>;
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

const nameOf = (tokens: string[], main: boolean, sure: boolean, guessed: string[]): Name => ({
  tokens,
  key: keyOf(tokens),
  main,
  sure,
  guessed,
  words: new Set(tokens),
  common: isCommonName(tokens),
  identifier: isIdentifierName(tokens),
});

/** Every way to read the names, without repeats; the sure ones first, so that no guess hides one. */
function nameList(
  names: { main: Array<string | undefined>; others: string[]; guesses?: Array<string | undefined> },
  shorten: (tokens: string[]) => string[],
): Name[] {
  const all = [names.main, names.others, names.guesses ?? []].flatMap((list, i) =>
    list.flatMap((value) =>
      readingsOf(value ?? '').map(({ tokens, guessed }) => {
        const short = shorten(tokens);
        const left = guessed.filter((g) => short.includes(g));
        return nameOf(short, i !== 1, i !== 2 && left.length === 0, left);
      }),
    ),
  );
  const seen = new Set<string>();
  return [...all.filter((n) => n.sure), ...all.filter((n) => !n.sure)].filter((n) => n.key !== '' && !seen.has(n.key) && seen.add(n.key));
}

const lc = (s: string) => s.toLowerCase();

export class MappingMatcher {
  private readonly datasets: Dataset[];
  private readonly datasetNames: Set<string>;
  private readonly tables: TableInfo[] = [];
  private readonly tableByName = new Map<string, TableInfo>();
  /** Word of a table name → tables. */
  private readonly tablesByWord = new Map<string, Set<TableInfo>>();
  /** Name of a table → tables; no guesses. */
  private readonly tablesByName = new Map<string, Set<TableInfo>>();
  private readonly relationships: Relationship[];
  private readonly conceptByName: Map<string, ConceptDocument>;
  /** Concept with a mapping → the tables (lower-cased) that hold its objects. */
  private readonly connected = new Map<string, string[]>();
  private readonly connectedTables = new Set<string>();
  private readonly infos = new Map<string, ConceptInfo>();
  /** Value types that more than one relationship leads to. */
  private readonly sharedTypes = new Set<string>();

  private similarities: Similarities = {};
  private rankings = new Map<string, Candidate[]>();
  /** Concept → how its tables compare by names and `datasets`: a second run that only adds `fields` uses them again. */
  private compared = new Map<string, Candidate[]>();

  constructor(private readonly input: MatchInput) {
    const model = readModel(input.semanticModel);
    this.relationships = model.relationships;
    this.datasets = model.datasets;
    this.datasetNames = new Set(model.datasets.map((d) => lc(d.name)));
    const used = new Set<string>();
    for (const role of input.concepts.flatMap((c) => c.relationships ?? []).flatMap((r) => r.roles ?? [])) {
      if (used.has(role.concept)) this.sharedTypes.add(role.concept);
      used.add(role.concept);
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
    return this.datasetNames.has(lc(name));
  }

  /** Reads the names of the tables and their fields, once for every run. */
  private *readTables(): Steps<void> {
    if (this.tables.length > 0) return;
    const into = relationshipsBy('to', this.relationships);
    const add = (map: Map<string, Set<TableInfo>>, key: string, table: TableInfo) => map.set(key, (map.get(key) ?? new Set()).add(table));
    for (const [position, dataset] of this.datasets.entries()) {
      yield;
      const table = tableInfo(dataset, position, into.get(lc(dataset.name)) ?? []);
      this.tables.push(table);
      this.tableByName.set(lc(dataset.name), table);
      for (const n of table.names) {
        if (n.sure) add(this.tablesByName, n.key, table);
        for (const word of n.tokens) add(this.tablesByWord, word, table);
      }
    }
  }

  /** The suggestions, with a pause possible after each table read and each concept. A second run with more `fields` compares again only what they touch. */
  *match(similarities: Similarities = {}): Steps<ConceptSuggestion[]> {
    if (similarities.datasets !== this.similarities.datasets || this.similarities.fields) this.compared = new Map();
    this.similarities = similarities;
    this.rankings = new Map();
    yield* this.readTables();
    const claims = yield* this.claims();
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
    const out: ConceptSuggestion[] = [];
    for (const name of this.input.names) {
      yield;
      const suggestion = suggestionOf(name);
      if (suggestion) {
        for (const target of this.targetsOf(name)) {
          yield;
          suggestionOf(target);
        }
      }
      const others = this.ranked(name).filter((c) => c.table !== suggestion?.table);
      out.push({
        concept: name,
        displayName: this.infoOf(name).displayName,
        suggestion: suggestion && {
          ...alternativeOf(suggestion),
          attributes: suggestion.attributes,
          relationships: this.relationshipsOf(name, suggestion, suggestionOf),
        },
        alternatives: others.slice(0, MAX_ALTERNATIVES).map((c) => alternativeOf(this.settle(name, { ...c, strong: false }, claims, []))),
      });
    }
    return out;
  }

  /** The other concepts whose table the relationships of `concept` depend on. */
  private targetsOf(concept: string): string[] {
    const links = linksToConnect(this.conceptByName.get(concept) as ConceptDocument, this.conceptByName);
    return links
      .flatMap((r) => (r.roles?.length === 1 ? [r.roles[0].concept] : []))
      .filter((t) => t !== concept && !this.connected.has(t) && this.conceptByName.has(t) && canConnect(this.conceptByName.get(t)!));
  }

  /** The concepts that want each table by its name, of the whole layer and not only of this page. */
  private *claims(): Steps<Map<TableInfo, Set<string>>> {
    const claims = new Map<TableInfo, Set<string>>();
    const add = (table: TableInfo, concept: string) => claims.set(table, (claims.get(table) ?? new Set()).add(concept));
    for (const c of this.input.concepts) {
      yield;
      if (!canConnect(c) || this.connected.has(c.name)) continue;
      const chosen = this.input.choices?.get(c.name);
      const table = chosen === undefined ? undefined : this.tableByName.get(lc(chosen));
      if (table) add(table, c.name);
      else for (const t of this.tablesNamed(conceptNames(c))) add(t, c.name);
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

  /** The tables with some evidence for the concept that are worth a comparison, best first. */
  private ranked(name: string): Candidate[] {
    const known = this.rankings.get(name);
    if (known) return known;
    const info = this.infoOf(name);
    const before = this.compared.get(name);
    const out = before
      ? before.map((c) => (this.hasNearField(info, c.table) ? this.compare(info, c.table) : c))
      : this.tablesFor(info).map((table) => this.compare(info, table));
    if (!before) this.compared.set(name, [...out]);
    out.sort((a, b) => b.score - a.score || a.table.position - b.table.position);
    this.rankings.set(name, out);
    return out;
  }

  private tablesNamed(names: Name[]): Set<TableInfo> {
    return new Set(names.flatMap((n) => (n.sure ? [...(this.tablesByName.get(n.key) ?? [])] : [])));
  }

  /**
   * The tables to compare: those with the name of the concept, those that share
   * its words or its meaning, and the few whose name says nothing but whose
   * fields have the exact names of the attributes.
   */
  private tablesFor(info: ConceptInfo): TableInfo[] {
    const named = this.tablesNamed(info.names);
    const sharing = new Set(info.names.flatMap((n) => n.tokens).flatMap((word) => [...(this.tablesByWord.get(word) ?? [])]));
    const meaning = this.similarities.datasets?.get(info.document.name);
    const telling: Array<{ table: TableInfo; count: number }> = [];
    const byFieldsAlone: Array<{ table: TableInfo; count: number }> = [];
    for (const table of this.tables) {
      const { count, distinctive } = sameFields(info, table);
      const known = named.has(table) || (meaning?.get(lc(table.dataset.name)) ?? 0) >= MEANING_MIN || (sharing.has(table) && nameEvidence(info.names, table.names).within);
      if (known) telling.push({ table, count });
      else if (distinctive >= MIN_FIELDS_WITHOUT_NAME && count / info.attributes.length >= MIN_FIT) byFieldsAlone.push({ table, count });
    }
    // Stable, so equals stay in the order of the document
    telling.sort((a, b) => Number(named.has(b.table)) - Number(named.has(a.table)) || b.count - a.count);
    byFieldsAlone.sort((a, b) => b.count - a.count);
    return [...telling.slice(0, MAX_COMPARED_TABLES), ...byFieldsAlone.slice(0, MAX_ALTERNATIVES + 1)].map((t) => t.table);
  }

  /** Whether a stored similarity is known between an attribute and a field of the table. */
  private hasNearField(info: ConceptInfo, table: TableInfo): boolean {
    const prefix = `${lc(table.dataset.name)}.`;
    return info.attributes.some((a) => [...(this.similarities.fields?.get(a.valueType)?.keys() ?? [])].some((f) => f.startsWith(prefix)));
  }

  private compare(info: ConceptInfo, table: TableInfo): Candidate {
    const name = nameEvidence(info.names, table.names);
    const meaning = this.similarities.datasets?.get(info.document.name)?.get(lc(table.dataset.name)) ?? 0;
    const attributes = matchAttributes(info, table, this.similarities.fields);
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
    if (table.declaredKey) {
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
    const found = linksToConnect(document, this.conceptByName).map((rel): RelationshipSuggestion => {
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
      // Which end is which cannot be told: "manages" and "reports to" are the same join
      if (target === concept) reasons.push('to_itself');
      if (!own.strong || !(connected?.length === 1 || suggested?.strong)) reasons.push('table_not_sure');
      return {
        ...base,
        semanticRelationship: closestByName(declared, rel).name,
        strength: reasons.length === 1 ? 'strong' : 'check',
        reasons,
      };
    });
    const uses = (name: string | null) => found.filter((r) => r.semanticRelationship === name).length;
    return found.map((r) =>
      r.semanticRelationship !== null && uses(r.semanticRelationship) > 1 ? { ...r, strength: 'check' as const, reasons: [...r.reasons, 'shared_declared' as const] } : r,
    );
  }

  /** Whether each column of the relationship is a field, so that a mapping can name it. */
  private isUsable(r: Relationship): boolean {
    return columnPairs(r, this.tableByName.get(lc(r.from))?.dataset, this.tableByName.get(lc(r.to))?.dataset) !== null;
  }

  private infoOf(name: string): ConceptInfo {
    const known = this.infos.get(name);
    if (known) return known;
    const info = conceptInfo(this.conceptByName.get(name) as ConceptDocument, this.conceptByName, this.sharedTypes);
    this.infos.set(name, info);
    return info;
  }
}

const alternativeOf = (c: Candidate): DatasetAlternative => ({
  dataset: c.table.dataset.name,
  strength: c.strong ? 'strong' : c.reasons[0] === 'no_evidence' ? 'none' : 'check',
  reasons: c.reasons,
});

/** Suggestions for the concepts of `input.names`, without a pause. */
export const matchConcepts = (input: MatchInput, similarities?: Similarities): ConceptSuggestion[] => runToEnd(new MappingMatcher(input).match(similarities));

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
  const names = nameList({ main: [dataset.name, dataset.label], others: dataset.synonyms }, withoutTableWords);
  const { key, keySource } = chooseKey(dataset, into);
  const owner = names.map((n) => n.tokens);
  const fields = dataset.fields.map((f, i): FieldInfo => ({
    name: f.name,
    position: i,
    names: nameList({ main: [f.name, f.label], others: f.synonyms }, (tokens) => withoutPrefix(tokens, owner)),
    description: new Set(f.description ? tokensOf(f.description) : []),
    kind: f.dataType ? KIND[builtInFor(f.dataType)] : null,
  }));
  const byName = new Set(fields.flatMap((f) => f.names.filter((n) => n.sure).map((n) => n.key)));
  return { dataset, position, names, key: key.map(lc), declaredKey: keySource === 'primary_key' || keySource === 'unique_key', fields, byName };
}

function conceptNames(document: ConceptDocument): Name[] {
  const { displayName, synonyms } = knectaAnnotations(document);
  return nameList({ main: [displayName, document.name], others: synonyms }, withoutTableWords);
}

function conceptInfo(document: ConceptDocument, concepts: ReadonlyMap<string, ConceptDocument>, sharedTypes: ReadonlySet<string>): ConceptInfo {
  const { displayName } = knectaAnnotations(document);
  const names = conceptNames(document);
  const owner = names.filter((n) => n.sure).map((n) => n.tokens);
  const identifying = new Set(document.identify_by ?? []);
  const attributes = attributesToConnect(document, concepts).map((rel): AttributeInfo => {
    const valueType = rel.roles?.[0]?.concept ?? '';
    const value = concepts.get(valueType);
    const own = knectaAnnotations(rel);
    const its = knectaAnnotations(value);
    // "Contact name" and "Name" can both be of type Name: a type in common use says little about one attribute
    const shared = sharedTypes.has(valueType);
    const ofType = value ? [its.displayName, valueType] : [];
    const words = withoutPrefix(tokensOf(rel.name), owner);
    // Nor does one that says less than the attribute itself
    const telling = (name: string | undefined) => {
      const tokens = withoutPrefix(tokensOf(name ?? ''), owner);
      return !shared && !(tokens.length < words.length && isWithin(tokens, new Set(words)));
    };
    return {
      name: rel.name,
      displayName: own.displayName ?? its.displayName ?? humanize(rel.name),
      valueType,
      names: nameList(
        {
          main: [rel.name, own.displayName, ...ofType.filter(telling)],
          others: [...own.synonyms, ...(shared ? [] : its.synonyms)],
          guesses: [...ofType, ...(shared ? its.synonyms : [])],
        },
        (tokens) => withoutPrefix(tokens, owner),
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

/** The names of the attributes that are names of fields too, and how many of them say something. */
function sameFields(info: ConceptInfo, table: TableInfo): { count: number; distinctive: number } {
  let count = 0;
  let distinctive = 0;
  for (const a of info.attributes) {
    const hit = a.names.find((n) => n.sure && table.byName.has(n.key));
    if (!hit) continue;
    count += 1;
    if (!hit.common) distinctive += 1;
  }
  return { count, distinctive };
}

function nameEvidence(concept: Name[], table: Name[]): { exact: boolean; main: boolean; within: boolean } {
  let exact = false;
  let main = false;
  let within = false;
  for (const c of concept) {
    for (const t of table) {
      if (c.key === t.key && c.sure && t.sure) {
        exact = true;
        main ||= c.main && t.main;
      }
      within ||= isWithin(c.tokens, t.words) || (!t.common && isWithin(t.tokens, c.words));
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
  const owner = info.names.filter((n) => n.sure).map((n) => n.tokens);
  // `vendor_no` of a table that is not named after vendors still starts with a name of the concept
  const fields = table.fields.map((f) => ({ ...f, names: f.names.map((n) => {
      const tokens = withoutPrefix(n.tokens, owner);
      if (tokens === n.tokens) return n;
      const guessed = n.guessed.filter((g) => tokens.includes(g));
      return nameOf(tokens, n.main, guessed.length === 0, guessed);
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
    // "Code" is `product_code` by its name and `id` by the key: the name wins, and a person decides
    const keyElsewhere = !hit.reasons.includes('key') && hits.some((o) => o.attribute === attribute && o.score === KEY_ALONE);
    const doubt = tie || keyElsewhere;
    const reasons: AttributeReason[] = doubt ? [...hit.reasons, 'similar_field'] : hit.reasons;
    return { ...base, field: hit.field.name, strength: hit.score >= SURE && !doubt ? 'strong' : 'check', reasons };
  });
}

/** Score from which a field is `strong`. */
const SURE = 80;
/** Score of two only keys whose names are different words for an identifier: less than any same name. */
const KEY_ALONE = 85;

function compareField(a: AttributeInfo, f: FieldInfo, isKey: boolean, similarity: number): { score: number; reasons: AttributeReason[] } | null {
  let exact = false;
  let main = false;
  let near = false;
  let identifier = false;
  for (const x of a.names) {
    for (const y of f.names) {
      const sure = x.sure && y.sure;
      if (sure && x.key === y.key) {
        exact = true;
        main ||= x.main && y.main;
      } else if (x.identifier && y.identifier) {
        identifier ||= sure;
      } else {
        near ||= nearName(x, y);
      }
    }
  }
  const described = a.names.some((n) => n.main && !n.common && isWithin(n.tokens, f.description));
  const meaning = similarity >= MEANING_MIN;

  const reasons: AttributeReason[] = [];
  let score = 0;
  if (isKey && (exact || identifier)) {
    reasons.push('key');
    score = exact ? 100 : KEY_ALONE;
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
function nearName(x: Name, y: Name): boolean {
  const [short, long] = x.tokens.length <= y.tokens.length ? [x, y] : [y, x];
  return !short.common && isWithin(short.tokens, long.words);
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
