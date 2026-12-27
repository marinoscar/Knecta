/**
 * The mappings of the matches a person confirmed (BF.9, #1236). Pure: it
 * checks every table, field and relationship against the semantic model again
 * and writes the Ossie mapping itself. The objects, the attributes and a link
 * whose foreign key is in the concept's own table have the shape the seed
 * writes. A link whose foreign key is in the table of the other concept has not:
 * the seed never writes one. Its objects are read from that table, so the
 * concept maps to that dataset too: "Supplier holds Contract" cannot be answered
 * without the contracts. A business relationship is mapped only through a
 * declared relationship between the two tables; it never becomes a join.
 */
import type { ConceptDocument, ConceptMapping, LinkMapping, ObjectMapping } from '../business.types';
import { chooseKey, fieldExpression, readModel, relationshipsBy, spelledAs, type Dataset, type Relationship } from '../business-seed';
import { expressionFieldRefs } from '../business-expressions';
import { attributesToConnect, canConnect, columnPairs, declaredBetween, linksToConnect } from './mapping-matcher';

export interface MappingItem {
  concept: string;
  dataset: string;
  fields: Array<{ attribute: string; field: string }>;
  relationships: Array<{ name: string; semanticRelationship: string }>;
}

export type MappingItemProblemCode =
  | 'CONCEPT_NOT_FOUND'
  | 'CONCEPT_HAS_NO_DATA_OF_ITS_OWN'
  | 'DATASET_NOT_FOUND'
  | 'ATTRIBUTE_NOT_FOUND'
  | 'FIELD_NOT_FOUND'
  | 'RELATIONSHIP_NOT_FOUND'
  | 'RELATIONSHIP_NOT_DECLARED'
  | 'TARGET_NOT_CONNECTED'
  | 'NOTHING_IDENTIFIES';

export interface MappingItemProblem {
  code: MappingItemProblemCode;
  concept: string;
  /** What of the item is wrong: names only. */
  dataset?: string;
  attribute?: string;
  field?: string;
  relationship?: string;
  semanticRelationship?: string;
  message: string;
}

export interface BuiltMappings {
  mappings: ConceptMapping[];
  /** `identify_by` for the concepts that have none and whose table has a key with mapped attributes. */
  identifyBy: Map<string, string[]>;
  /** Concepts of the request that have a mapping already: none of them is written. */
  alreadyConnected: string[];
  problems: MappingItemProblem[];
}

/** A concept in one dataset: the attribute that reads each field, and what tells its objects apart. */
interface Place {
  dataset: Dataset;
  /** Field (as the dataset spells it) → attribute. */
  attributeOf: Map<string, string>;
  objects: ObjectMapping;
}

const lc = (s: string) => s.toLowerCase();

export function buildMappings(input: {
  semanticModel: unknown;
  concepts: ConceptDocument[];
  mappings: ConceptMapping[];
  items: MappingItem[];
}): BuiltMappings {
  const model = readModel(input.semanticModel);
  const datasets = new Map(model.datasets.map((d) => [lc(d.name), d]));
  const into = relationshipsBy('to', model.relationships);
  const concepts = new Map(input.concepts.map((c) => [c.name, c]));
  const stored = new Map(input.mappings.map((m) => [m.concept, m]));
  const problems: MappingItemProblem[] = [];
  const identifyBy = new Map<string, string[]>();
  const alreadyConnected = input.items.filter((i) => stored.has(i.concept)).map((i) => i.concept);

  // Where each concept of the request is, before any relationship: they may name each other
  const placed: Array<{ item: MappingItem; document: ConceptDocument; place: Place; attributes: LinkMapping[] }> = [];
  for (const item of input.items) {
    if (stored.has(item.concept)) continue;
    const problem = (p: Omit<MappingItemProblem, 'concept'>) => problems.push({ concept: item.concept, ...p });
    const document = concepts.get(item.concept);
    if (!document) {
      problem({ code: 'CONCEPT_NOT_FOUND', message: `The ontology has no concept "${item.concept}"` });
      continue;
    }
    if (!canConnect(document)) {
      problem({ code: 'CONCEPT_HAS_NO_DATA_OF_ITS_OWN', message: `"${item.concept}" is a value or a calculated concept: no table holds it` });
      continue;
    }
    const dataset = datasets.get(lc(item.dataset));
    if (!dataset) {
      problem({ code: 'DATASET_NOT_FOUND', dataset: item.dataset, message: `The semantic model has no dataset "${item.dataset}"` });
      continue;
    }

    const fieldNames = dataset.fields.map((f) => f.name);
    const known = new Map(attributesToConnect(document, concepts).map((r) => [r.name, r]));
    const fieldOf = new Map<string, string>();
    for (const { attribute, field } of item.fields) {
      const spelled = spelledAs(field, fieldNames);
      if (!known.has(attribute)) {
        problem({ code: 'ATTRIBUTE_NOT_FOUND', attribute, message: `"${item.concept}" has no attribute "${attribute}" that a field can hold` });
      } else if (spelled === undefined) {
        problem({ code: 'FIELD_NOT_FOUND', dataset: dataset.name, attribute, field, message: `The dataset "${dataset.name}" has no field "${field}"` });
      } else {
        fieldOf.set(attribute, spelled);
      }
    }

    const identity = identityOf(document, dataset, fieldOf, chooseKey(dataset, into.get(lc(dataset.name)) ?? []).key);
    if (!identity) {
      // Said once: a wrong field is the reason already
      if (item.fields.length === 0) {
        problem({
          code: 'NOTHING_IDENTIFIES',
          dataset: dataset.name,
          message: `Nothing tells the rows of "${dataset.name}" apart: it has no key of one field, so give at least one field for "${item.concept}"`,
        });
      }
      continue;
    }
    if (identity.identifyBy) identifyBy.set(item.concept, identity.identifyBy);
    const attributeOf = new Map<string, string>();
    for (const [attribute, field] of fieldOf) if (!attributeOf.has(field)) attributeOf.set(field, attribute);
    const attributes = [...known.values()].flatMap((r): LinkMapping[] => {
      const field = fieldOf.get(r.name);
      if (field === undefined) return [];
      return [{ relationship: r.name, object_mapping: { concept: r.roles?.[0]?.concept, expression: fieldExpression(dataset.name, field) } }];
    });
    placed.push({ item, document, place: { dataset, attributeOf, objects: identity.objects }, attributes });
  }

  const places = new Map<string, Place[]>(placed.map((p) => [p.document.name, [p.place]]));
  const placesOf = (concept: string): Place[] => {
    const known = places.get(concept);
    if (known) return known;
    const mapping = stored.get(concept);
    const found = mapping ? storedPlaces(mapping, datasets) : [];
    places.set(concept, found);
    return found;
  };

  const mappings = placed.map(({ item, document, place, attributes }): ConceptMapping => {
    const problem = (p: Omit<MappingItemProblem, 'concept'>) => problems.push({ concept: item.concept, ...p });
    const links = new Map(linksToConnect(document, concepts).map((r) => [r.name, r]));
    const children: LinkMapping[] = [...attributes];
    /** Links whose rows are in the table of the other concept, each with a subject of its own. */
    const elsewhere: LinkMapping[] = [];
    for (const { name, semanticRelationship } of item.relationships) {
      const rel = links.get(name);
      const target = rel?.roles?.length === 1 ? rel.roles[0].concept : undefined;
      if (target === undefined) {
        problem({ code: 'RELATIONSHIP_NOT_FOUND', relationship: name, message: `"${item.concept}" has no relationship "${name}" to one other concept` });
        continue;
      }
      const targets = placesOf(target);
      if (targets.length === 0) {
        problem({ code: 'TARGET_NOT_CONNECTED', relationship: name, message: `"${target}" has no table: connect it too, or leave "${name}" out` });
        continue;
      }
      const link = targets.map((t) => linkThrough(name, target, place, t, model.relationships, semanticRelationship)).find((l) => l !== null);
      if (!link) {
        problem({
          code: 'RELATIONSHIP_NOT_DECLARED',
          relationship: name,
          semanticRelationship,
          message: `The semantic model declares no usable relationship "${semanticRelationship}" between "${place.dataset.name}" and the table of "${target}"`,
        });
      } else if (link.subject) {
        elsewhere.push({ object_mapping: link.subject, children: [link.child] });
      } else {
        children.push(link.child);
      }
    }
    const linkMappings: LinkMapping[] = [...(children.length > 0 ? [{ object_mapping: copy(place.objects), children }] : []), ...elsewhere];
    return { concept: item.concept, object_mappings: [copy(place.objects)], ...(linkMappings.length > 0 ? { link_mappings: linkMappings } : {}) };
  });
  return { mappings, identifyBy, alreadyConnected, problems };
}

const copy = (om: ObjectMapping): ObjectMapping => structuredClone(om);

/**
 * What tells the objects apart, best first: the attributes that identify the
 * concept, the key of the table through its attributes, a key of one field that
 * no attribute reads, every mapped field.
 */
function identityOf(
  document: ConceptDocument,
  dataset: Dataset,
  fieldOf: Map<string, string>,
  key: string[],
): { objects: ObjectMapping; identifyBy?: string[] } | null {
  const by = (attributes: string[]): ObjectMapping => ({
    referent_mappings: attributes.map((a) => ({ relationship: a, expression: fieldExpression(dataset.name, fieldOf.get(a) as string) })),
  });
  const own = document.identify_by ?? [];
  if (own.length > 0 && own.every((a) => fieldOf.has(a))) return { objects: by(own) };
  const throughKey = key.map((k) => [...fieldOf].find(([, field]) => field === k)?.[0]);
  if (throughKey.length > 0 && throughKey.every((a): a is string => a !== undefined)) {
    return { objects: by(throughKey), ...(own.length === 0 ? { identifyBy: throughKey } : {}) };
  }
  if (key.length === 1) return { objects: { expression: fieldExpression(dataset.name, key[0]) } };
  return fieldOf.size > 0 ? { objects: by([...fieldOf.keys()]) } : null;
}

/** The tables of a concept that has a mapping, read back from its object mappings that name one field per attribute. */
function storedPlaces(mapping: ConceptMapping, datasets: Map<string, Dataset>): Place[] {
  return (mapping.object_mappings ?? []).flatMap((om): Place[] => {
    const referents = om.referent_mappings ?? [];
    const refs = [om.expression, ...referents.map((r) => r.expression)].flatMap((e) => (typeof e === 'string' ? expressionFieldRefs(e) : []));
    const names = new Set(refs.map((r) => lc(r.dataset)));
    const dataset = names.size === 1 ? datasets.get([...names][0]) : undefined;
    if (!dataset) return [];
    const attributeOf = new Map<string, string>();
    for (const r of referents) {
      const own = typeof r.expression === 'string' ? expressionFieldRefs(r.expression) : [];
      const field = own.length === 1 ? spelledAs(own[0].field, dataset.fields.map((f) => f.name)) : undefined;
      // An expression that does more than read the field says nothing about the field itself
      if (field !== undefined && isPlain(r.expression as string, dataset.name, field)) attributeOf.set(field, r.relationship.replace(`${mapping.concept}.`, ''));
    }
    const { concept: _role, ...objects } = om;
    return [{ dataset, attributeOf, objects }];
  });
}

const isPlain = (expression: string, dataset: string, field: string) =>
  lc(expression.replace(/["\s]/g, '')) === lc(`${dataset}.${field}`.replace(/["\s]/g, ''));

/** The objects of a concept read from the columns of another table that point at it; null when a column of several has no attribute. */
function pointedAt(place: Place, from: string, pairs: Array<{ own: string; other: string }>): ObjectMapping | null {
  const attributes = pairs.map((p) => place.attributeOf.get(p.own));
  if (attributes.every((a): a is string => a !== undefined)) {
    return { referent_mappings: attributes.map((a, i) => ({ relationship: a, expression: fieldExpression(from, pairs[i].other) })) };
  }
  return pairs.length === 1 ? { expression: fieldExpression(from, pairs[0].other) } : null;
}

/**
 * The link through one declared relationship. The rows of the link are those of
 * the table that has the foreign key: when it is the other concept's,
 * `subject` finds this concept there.
 */
function linkThrough(
  relationship: string,
  concept: string,
  own: Place,
  target: Place,
  relationships: Relationship[],
  semanticRelationship: string,
): { child: LinkMapping; subject?: ObjectMapping } | null {
  for (const r of declaredBetween(relationships, own.dataset.name, target.dataset.name)) {
    if (r.name !== semanticRelationship) continue;
    const pointsAway = lc(r.from) === lc(own.dataset.name);
    const pairs = pointsAway ? columnPairs(r, own.dataset, target.dataset) : columnPairs(r, target.dataset, own.dataset);
    if (!pairs) continue;
    if (pointsAway) {
      const objects = pointedAt(target, own.dataset.name, pairs.map((p) => ({ own: p.to, other: p.from })));
      if (objects) return { child: { relationship, object_mapping: { concept, ...objects } } };
    } else {
      const subject = pointedAt(own, target.dataset.name, pairs.map((p) => ({ own: p.to, other: p.from })));
      if (subject) return { subject, child: { relationship, object_mapping: { concept, ...copy(target.objects) } } };
    }
  }
  return null;
}
