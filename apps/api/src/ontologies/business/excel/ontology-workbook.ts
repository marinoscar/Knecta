/**
 * The ontology workbook (XL.7, #1264; `docs/specs/EXCEL-WORKBOOKS.md`
 * section 2.3). Pure: no database, no logging.
 *
 * The words are those of the concept form (`business-compose.ts`), which
 * decides what is an attribute and what a relationship. `ontologyRows` is the
 * one function that turns a layer into cells. The export writes its result and
 * the import compares a file with it, so a second version of it would report
 * changes nobody made.
 */
import { joinList } from '../../../common/excel/cell-list';
import type { CellText, ColumnSpec, SheetRow, SheetSpec, WorkbookInput } from '../../../common/excel/workbook.types';
import {
  composeNew,
  composedConcept,
  conceptDisplayName,
  rolesOf,
  sharedValueTypes,
  type ComposeBody,
  type ComposeContext,
  type NotShownCode,
  type ValueKind,
  VALUE_KINDS,
} from '../business-compose';
import { documentDomains, conceptDomain, listedDomains, sameDomain, withListedDomains, type DomainDocument } from '../business-domains';
import { expressionFieldRefs, indexSemanticModel, type FieldReference } from '../business-expressions';
import type { BusinessLayer, StoredConcept } from '../business-ontology-read.service';
import { fieldExpression, readModel } from '../business-seed';
import {
  BUILT_IN_ENTITY_ROOT,
  type ConceptDocument,
  type ConceptMapping,
  type LinkMapping,
  type ObjectMapping,
  type OntologyDocument,
} from '../business.types';
import { deriveStatus, type MappingStatus } from '../mapping-status';

export const ONTOLOGY_FORMAT = 'knecta.ontology.xlsx/v1';

export const ONTOLOGY_SHEET_KEYS = ['domains', 'concepts', 'attributes', 'relationships'] as const;
export type OntologySheetKey = (typeof ONTOLOGY_SHEET_KEYS)[number];

/** The rows of each sheet, in layer order. `cells` is by column key, with the stored text as it is, or null. */
export type OntologyRows = Record<OntologySheetKey, SheetRow[]>;

/**
 * What the rows are made of; a `BusinessLayer` fits. Read it with
 * `withSemanticModel: true`, else the data columns cannot tell a status or a
 * declared relationship.
 */
export interface OntologyWorkbookLayer {
  ontology: Pick<BusinessLayer['ontology'], 'semanticModel'>;
  concepts: ReadonlyArray<Pick<StoredConcept, 'id' | 'document' | 'mapping'>>;
  /** The root document: its list of domains (#1291). */
  document: Pick<DomainDocument, 'annotations'>;
}

export interface OntologyWorkbookInput {
  layer: Pick<BusinessLayer, 'ontology' | 'model' | 'document' | 'concepts'>;
  exportedAt: Date;
  /** The semantic model the data is read from; `hidden` when the person may not use it. */
  model?: WorkbookModel | 'hidden' | null;
}

export interface WorkbookModel {
  id: string;
  name: string;
  version: number;
  /** Names of its connections. */
  connections: string[];
}

export const HIDDEN_MODEL = 'A semantic model you have no access to';

export const VALUE_KIND_LABELS: Record<ValueKind, string> = {
  text: 'Text',
  integer: 'Integer',
  decimal: 'Decimal',
  boolean: 'Yes or no',
  date: 'Date',
  datetime: 'Date and time',
};

const YES_NO = ['Yes', 'No'];

const DATA_LABELS: Record<MappingStatus, string> = {
  mapped: 'Connected',
  partial: 'Partly connected',
  conflicting: 'Sources disagree',
  none: 'No data yet',
};
const CALCULATED = 'Calculated';

// ─── Names ───────────────────────────────────────────────────────────────────

const lc = (s: string) => s.toLowerCase();

/**
 * What each entity concept is called on every sheet, by technical name: the
 * display name, or `Product (ProductVariant)` when another concept has the same
 * display name, letter case ignored.
 */
export function conceptLabels(concepts: Iterable<ConceptDocument>): Map<string, string> {
  const entities = [...concepts].filter((c) => c.type === 'EntityType');
  const labels = new Map(entities.map((c) => [c.name, conceptDisplayName(c)]));
  const qualified = new Set<string>();
  // Again, in case a display name reads like a qualified one of two others
  for (let changed = true; changed; ) {
    changed = false;
    const count = new Map<string, number>();
    for (const label of labels.values()) count.set(lc(label), (count.get(lc(label)) ?? 0) + 1);
    for (const [name, label] of labels) {
      if (qualified.has(name) || (count.get(lc(label)) as number) < 2) continue;
      labels.set(name, `${label} (${name})`);
      qualified.add(name);
      changed = true;
    }
  }
  return labels;
}

// ─── What the form sees ──────────────────────────────────────────────────────

/** `composedConcept` of every entity concept, with what `layerContext` would give, built once for the whole layer. */
function formsOf(concepts: OntologyWorkbookLayer['concepts']) {
  const byName = new Map(concepts.map((c) => [c.document.name, c.document]));
  const used = new Set<string>();
  for (const { document } of concepts) for (const name of rolesOf(document)) used.add(name);
  const shared = sharedValueTypes(byName.values(), used);
  const context = (mapping: ConceptMapping | null): ComposeContext => ({
    conceptOf: (name) => byName.get(name),
    isShared: (name) => shared.has(name),
    mapping,
  });
  const forms = concepts
    .filter((c) => c.document.type === 'EntityType')
    .map((stored) => ({ stored, view: composedConcept(stored.document, context(stored.mapping)) }));
  return { byName, forms };
}

/** The entity concepts as the form shows them, and the label of a concept by technical name, for the import. */
export function ontologyFormsOf(concepts: OntologyWorkbookLayer['concepts']) {
  const { byName, forms } = formsOf(concepts);
  const labels = conceptLabels(byName.values());
  return Object.assign(forms, { label: (name: string, otherwise: string) => labels.get(name) ?? otherwise });
}

// ─── The data columns ────────────────────────────────────────────────────────

const refsOf = (om: ObjectMapping): FieldReference[] => {
  const out: FieldReference[] = [];
  const visit = (node: { expression?: string; referent_mappings?: ObjectMapping['referent_mappings'] }) => {
    if (typeof node.expression === 'string') out.push(...expressionFieldRefs(node.expression));
    node.referent_mappings?.forEach(visit);
  };
  visit(om);
  return out;
};

const refKey = (dataset: string, field: string) => `${lc(dataset)}\u0000${lc(field)}`;
const columnsKey = (dataset: string, columns: string[]) => `${lc(dataset)}\u0000${[...new Set(columns.map(lc))].sort().join('\u0000')}`;

/** The links of each relationship of a mapping: what finds the other end, and what finds the subject. */
interface Link {
  subject: ObjectMapping;
  target: ObjectMapping;
}

function linksByName(mapping: ConceptMapping): Map<string, Link[]> {
  const out = new Map<string, Link[]>();
  const prefix = `${mapping.concept}.`;
  const visit = (node: LinkMapping, subject: ObjectMapping) => {
    if (node.relationship !== undefined) {
      const name = node.relationship.startsWith(prefix) ? node.relationship.slice(prefix.length) : node.relationship;
      const links = out.get(name) ?? [];
      links.push({ subject, target: node.object_mapping });
      out.set(name, links);
    }
    node.children?.forEach((child) => visit(child, subject));
  };
  for (const top of mapping.link_mappings ?? []) visit(top, top.object_mapping);
  return out;
}

/** `dataset.field` when the data of the attribute is one field, else null. */
function dataField(name: string, mapping: ConceptMapping, links: Map<string, Link[]>): CellText {
  let refs = (links.get(name) ?? []).flatMap((link) => refsOf(link.target));
  // An identifier may be read only where the objects of the concept are found
  if (refs.length === 0) {
    refs = (mapping.object_mappings ?? [])
      .flatMap((om) => om.referent_mappings ?? [])
      .filter((r) => r.relationship === name || r.relationship === `${mapping.concept}.${name}`)
      .flatMap((r) => refsOf({ referent_mappings: [r] }));
  }
  const fields = new Map(refs.map((r) => [refKey(r.dataset, r.field), r]));
  if (fields.size !== 1) return null;
  const [ref] = fields.values();
  return fieldExpression(ref.dataset, ref.field);
}

const datasetsOfObjects = (mapping: ConceptMapping | null | undefined): Set<string> =>
  new Set((mapping?.object_mappings ?? []).flatMap((om) => refsOf(om).map((r) => lc(r.dataset))));

/** The declared relationships of the semantic model, by the columns of their foreign key. */
function declaredByKey(semanticModel: unknown) {
  const out = new Map<string, ReturnType<typeof readModel>['relationships']>();
  for (const relationship of readModel(semanticModel).relationships) {
    const key = columnsKey(relationship.from, relationship.fromColumns);
    const list = out.get(key);
    if (list) list.push(relationship);
    else out.set(key, [relationship]);
  }
  return out;
}

/** The declared relationship a link uses, when it is exactly one. */
function dataRelationship(
  links: Link[],
  own: Set<string>,
  target: Set<string>,
  declared: ReturnType<typeof declaredByKey>,
): CellText {
  const names = new Set<string>();
  /** The one dataset whose columns the object mapping reads, and those columns. */
  const columns = (om: ObjectMapping) => {
    const refs = refsOf(om);
    const datasets = new Set(refs.map((r) => lc(r.dataset)));
    return datasets.size === 1 ? { dataset: [...datasets][0], key: columnsKey(refs[0].dataset, refs.map((r) => r.field)) } : null;
  };
  for (const link of links) {
    // The foreign key is in the concept's own table: the link's other end is read from it
    const away = columns(link.target);
    if (away && own.has(away.dataset)) {
      for (const r of declared.get(away.key) ?? []) {
        if (target.size === 0 || target.has(lc(r.to))) names.add(r.name);
      }
    }
    // It is in the other table: the subject of the link is read from that one
    const toward = columns(link.subject);
    if (toward && !own.has(toward.dataset)) {
      for (const r of declared.get(toward.key) ?? []) if (own.has(lc(r.to))) names.add(r.name);
    }
  }
  return names.size === 1 ? [...names][0] : null;
}

// ─── Domains ─────────────────────────────────────────────────────────────────

/** The hidden id of a domain row: the name at the time of the export, so that a rename is told from a new row. */
export const domainRowId = (name: string) => `domain/${name}`;

/** One row per listed domain and per domain a concept names, with its number of entity concepts. */
function domainRows(layer: OntologyWorkbookLayer): SheetRow[] {
  const documents = layer.concepts.map((c) => c.document);
  const entities = documents.filter((c) => c.type === 'EntityType').flatMap((c) => conceptDomain(c) ?? []);
  return documentDomains({ annotations: layer.document.annotations, concepts: documents }).map(({ name, description }) => ({
    id: domainRowId(name),
    cells: { domain: name, description, concepts: String(entities.filter((d) => sameDomain(d, name)).length) },
  }));
}

// ─── Concepts as cells ───────────────────────────────────────────────────────

const list = (values: string[]): CellText => (values.length > 0 ? joinList(values) : null);

/** `hideData`: the data columns stay empty, for a person who may not use the semantic model. */
export function ontologyRows(layer: OntologyWorkbookLayer, { hideData = false } = {}): OntologyRows {
  const { byName, forms } = formsOf(layer.concepts);
  const labels = conceptLabels(byName.values());
  const semanticModel = layer.ontology.semanticModel ?? null;
  const index = indexSemanticModel(semanticModel);
  const types = new Map([...byName.values()].map((c) => [c.name, c.type]));
  const declared = declaredByKey(semanticModel);
  const mappingOf = new Map(layer.concepts.flatMap((c) => (c.mapping ? [[c.document.name, c.mapping] as const] : [])));

  const rows: OntologyRows = { domains: domainRows(layer), concepts: [], attributes: [], relationships: [] };
  for (const { stored, view } of forms) {
    const { id, document, mapping } = stored;
    const concept = labels.get(view.name) as string;
    const status = deriveStatus(document, mapping, index, types).status;
    rows.concepts.push({
      id,
      cells: {
        concept,
        domain: view.domain,
        // Value types and `Any` in `extends` have no label: they are kept, not shown
        kindOf: list((document.extends ?? []).flatMap((name) => labels.get(name) ?? [])),
        description: view.description,
        synonyms: list(view.synonyms),
        data: (document.derived_by ?? []).length > 0 ? CALCULATED : status === null ? null : DATA_LABELS[status],
      },
    });

    const links = mapping ? linksByName(mapping) : new Map<string, Link[]>();
    for (const attribute of view.attributes) {
      rows.attributes.push({
        id: `${id}/${attribute.name}`,
        cells: {
          concept,
          attribute: attribute.displayName,
          valueKind: VALUE_KIND_LABELS[attribute.valueKind],
          identifier: attribute.identifier ? 'Yes' : 'No',
          description: attribute.description,
          dataField: mapping && !hideData ? dataField(attribute.name, mapping, links) : null,
        },
      });
    }
    const own = datasetsOfObjects(mapping);
    for (const relationship of view.relationships) {
      const used = links.get(relationship.name);
      rows.relationships.push({
        id: `${id}/${relationship.name}`,
        cells: {
          concept,
          verb: relationship.verb,
          related: labels.get(relationship.concept) ?? relationship.conceptDisplayName,
          description: relationship.description,
          dataRelationship: used && !hideData ? dataRelationship(used, own, datasetsOfObjects(mappingOf.get(relationship.concept)), declared) : null,
        },
      });
    }
  }
  return rows;
}

// ─── The sheets ──────────────────────────────────────────────────────────────

const required = (key: string, header: string, width: number, help: string, more: Partial<ColumnSpec> = {}): ColumnSpec => ({
  key,
  header,
  width,
  help,
  kind: 'required',
  ...more,
});
const optional = (key: string, header: string, width: number, help: string, more: Partial<ColumnSpec> = {}): ColumnSpec =>
  required(key, header, width, help, { kind: 'optional', ...more });

const listOf = (name: string, strict = true) => ({ list: { name, strict } });

const cell = (table: string, header: string) => `${table}[[#This Row],[${header}]]`;

const missing = (table: string, header: string) => ({ when: `${cell(table, header)}=""`, message: `${header} is missing` });

/** The same values in these columns on another row. `COUNTIF` is for names only: it reads wildcards. */
const twice = (table: string, headers: string[], message: string) => ({
  when: `COUNTIFS(${headers.map((header) => `${table}[${header}],${cell(table, header)}`).join(',')})>1`,
  message,
});

const unknownConcept = (table: string) => ({
  when: `COUNTIF(tblConcepts[Concept],${cell(table, 'Concept')})=0`,
  message: 'Unknown concept',
});

/** The sheets, as the writer and the reader take them. */
export function ontologySheetSpecs(): Record<OntologySheetKey, SheetSpec> {
  const concepts: SheetSpec = {
    key: 'concepts',
    name: 'Concepts',
    title: 'Concepts',
    subtitle: 'One row per thing the business talks about',
    table: 'tblConcepts',
    frozenColumns: 1,
    columns: [
      required('concept', 'Concept', 28, 'The name people use for it.'),
      optional('domain', 'Domain', 18, 'The part of the business. A new name makes a new domain.', listOf('DomainNames', false)),
      optional('kindOf', 'Kind of', 24, 'Concepts it is a kind of, separated with a semicolon.', listOf('ConceptNames', false)),
      optional('description', 'Description', 60, 'What the concept means.'),
      optional('synonyms', 'Synonyms', 34, 'Other words for it, separated with a semicolon.'),
      { key: 'data', header: 'Data', width: 18, kind: 'information', help: 'Whether Knecta has data for it.' },
    ],
    check: [missing('tblConcepts', 'Concept'), twice('tblConcepts', ['Concept'], 'Concept is there twice')],
  };
  const dataFieldCell = cell('tblAttributes', 'Data field');
  const attributes: SheetSpec = {
    key: 'attributes',
    name: 'Attributes',
    title: 'Attributes',
    subtitle: 'One row per thing known about a concept',
    table: 'tblAttributes',
    frozenColumns: 2,
    columns: [
      required('concept', 'Concept', 28, 'A name from the Concepts sheet.', listOf('ConceptNames')),
      required('attribute', 'Attribute', 28, 'The name people use for it.'),
      required('valueKind', 'Kind of value', 16, 'What sort of value it is.', listOf('ValueKinds')),
      optional('identifier', 'Identifier', 11, 'Yes when it tells one from another.', listOf('YesNo')),
      optional('description', 'Description', 60, 'What the value means.'),
      optional('dataField', 'Data field', 32, 'dataset.field, to connect a new concept; change the others in Knecta.', { code: true }),
    ],
    check: [
      missing('tblAttributes', 'Concept'),
      unknownConcept('tblAttributes'),
      missing('tblAttributes', 'Attribute'),
      twice('tblAttributes', ['Concept', 'Attribute'], 'Attribute is there twice'),
      missing('tblAttributes', 'Kind of value'),
      { when: `AND(${dataFieldCell}<>"",NOT(ISNUMBER(FIND(".",${dataFieldCell}))))`, message: 'Write dataset.field' },
    ],
  };
  const related = cell('tblLinks', 'Related concept');
  const relationships: SheetSpec = {
    key: 'relationships',
    name: 'Relationships',
    title: 'Relationships',
    subtitle: 'One row per sentence between two concepts',
    table: 'tblLinks',
    frozenColumns: 3,
    columns: [
      required('concept', 'Concept', 28, 'A name from the Concepts sheet.', listOf('ConceptNames')),
      required('verb', 'Verb', 26, 'The words between the two, for example "belongs to".'),
      required('related', 'Related concept', 28, 'A name from the Concepts sheet.', listOf('ConceptNames')),
      optional('description', 'Description', 60, 'What the relationship means.'),
      optional('dataRelationship', 'Data relationship', 36, 'A join of the semantic model, for a new concept; change others in Knecta.', {
        code: true,
      }),
    ],
    check: [
      missing('tblLinks', 'Concept'),
      unknownConcept('tblLinks'),
      missing('tblLinks', 'Verb'),
      {
        // `Any` is the root of all concepts and has no row
        when: `AND(${related}<>"${BUILT_IN_ENTITY_ROOT}",OR(${related}="",COUNTIF(tblConcepts[Concept],${related})=0))`,
        message: 'Unknown related concept',
      },
      twice('tblLinks', ['Concept', 'Verb', 'Related concept'], 'Row is there twice'),
    ],
  };
  const domains: SheetSpec = {
    key: 'domains',
    name: 'Domains',
    title: 'Domains',
    subtitle: 'One row per area of your business',
    table: 'tblDomains',
    frozenColumns: 1,
    columns: [
      required('domain', 'Domain', 24, 'The name of an area of the business.'),
      optional('description', 'Description', 70, 'What belongs to the area.'),
      { key: 'concepts', header: 'Concepts', width: 12, kind: 'information', help: 'How many concepts are in it.' },
    ],
    check: [missing('tblDomains', 'Domain'), twice('tblDomains', ['Domain'], 'Domain is there twice')],
  };
  return { domains, concepts, attributes, relationships };
}

// ─── The workbook ────────────────────────────────────────────────────────────

const HOLDS: Record<OntologySheetKey, string> = {
  domains: 'The areas of the business',
  concepts: 'The things the business talks about',
  attributes: 'What is known about each concept',
  relationships: 'How the concepts relate',
};

const STEPS: [string, string][] = [
  ['Edit or add rows', 'Change the white cells. Type a new row right under a table. Leave Check and Knecta ID alone.'],
  ['Look at Check', 'Every row says OK, or what to fix in it.'],
  ['Import into Knecta', 'Choose this file under Import on the ontology. You see every change before it is saved.'],
  ['Removing something', 'A deleted row removes nothing in Merge. Choose Replace to remove what the file leaves out.'],
];

const NO_DATA_NEEDED: [string, string] = [
  'No data needed',
  'A concept can exist before any data does. Leave the data columns empty.',
];

const META_NOTE = 'Do not edit this sheet or the other hidden sheet: Knecta reads them when you import.';

const SUBTITLE = 'Ontology workbook';

/** What the form does not show, in words. `hierarchy` is told apart below: the Kind of column shows concepts. */
const NOT_SHOWN_WORDS: Record<Exclude<NotShownCode, 'hierarchy'>, string> = {
  rules: 'rules',
  derived_concept: 'calculated concepts',
  derived_attributes: 'calculated attributes',
  derived_relationships: 'calculated relationships',
  multi_role_relationships: 'relationships of three concepts or more',
  flags: 'yes or no facts about one concept',
  custom_value_types: 'attributes with a custom kind of value',
  identifiers: 'identifiers that are not one of the attributes',
  multiplicity: 'how many a relationship allows',
  wording: 'other sentences and second descriptions',
  attribute_synonyms: 'other names of attributes',
  annotations: 'annotations and web identifiers',
};

function keptButNotShown(document: OntologyDocument, concepts: OntologyWorkbookLayer['concepts']): string {
  const { byName, forms } = formsOf(concepts);
  const codes = new Set<NotShownCode>(forms.flatMap(({ view }) => view.notShown));
  if ((document.requires ?? []).length > 0) codes.add('rules');
  const moreOfDomains = listedDomains(document).some((entry) => Object.keys(entry).some((key) => key !== 'name' && key !== 'description'));
  const words = (Object.keys(NOT_SHOWN_WORDS) as Array<keyof typeof NOT_SHOWN_WORDS>)
    .filter((code) => codes.has(code))
    .map((code) => NOT_SHOWN_WORDS[code]);
  const otherParent = forms.some(({ stored }) =>
    (stored.document.extends ?? []).some((name) => byName.get(name)?.type !== 'EntityType'),
  );
  if (otherParent) words.push('kinds that are not concepts');
  if (moreOfDomains) words.push('other facts about domains');
  const rules = (document.requires ?? []).length + concepts.reduce((n, c) => n + (c.document.requires ?? []).length, 0);
  const named = words.map((word) => (word === NOT_SHOWN_WORDS.rules && rules > 0 ? `${rules} ${rules === 1 ? 'rule' : 'rules'}` : word));
  return named.length > 0
    ? `${named.join(', ')}. ${named.length === 1 && rules === 1 ? 'It stays' : 'They stay'} in Knecta when you import this file.`
    : 'Anything Knecta stores that has no column here stays in Knecta when you import this file.';
}

/** What an ontology workbook and the template share: the sheets and their lists. */
function sheetsAndLists(rows: OntologyRows): Pick<WorkbookInput, 'sheets' | 'lists'> {
  const specs = ontologySheetSpecs();
  return {
    sheets: ONTOLOGY_SHEET_KEYS.map((key) => ({
      spec: specs[key],
      description: HOLDS[key],
      countColumn: key === 'attributes' ? 'attribute' : key === 'domains' ? 'domain' : 'concept',
      rows: rows[key],
    })),
    lists: {
      ConceptNames: { sheet: 'concepts', column: 'concept' },
      DomainNames: { sheet: 'domains', column: 'domain' },
      ValueKinds: VALUE_KINDS.map((kind) => VALUE_KIND_LABELS[kind]),
      YesNo: YES_NO,
    },
  };
}

const COLUMNS_MEAN =
  'Required: write a value in every row. Optional: may stay empty. Information: Knecta fills it in and does not read it. ' +
  'Data link: for a new concept only; change the others in Knecta.';

const IMPORT_SAFELY =
  'Open the ontology and choose Import. Knecta shows every change before it saves. If the ontology reads another semantic model, ' +
  'Knecta tells you and asks what to do with the data links. You can go back in History. Do not rename the sheets or column headers.';

/** How much of the ontology is connected to data, in words. */
function withData(layer: OntologyWorkbookInput['layer'], rows: OntologyRows): string {
  const entities = layer.concepts.filter((c) => c.document.type === 'EntityType');
  const count = (all: SheetRow[], key: string) => `${all.filter((r) => r.cells[key]).length} of ${all.length}`;
  return (
    `${entities.filter((c) => c.mapping).length} of ${entities.length} concepts. ` +
    `${count(rows.attributes, 'dataField')} attributes. ${count(rows.relationships, 'dataRelationship')} relationships.`
  );
}

export function ontologyWorkbook({ layer, exportedAt, model = null }: OntologyWorkbookInput): WorkbookInput {
  const at = exportedAt.toISOString();
  const version = String(layer.model?.version ?? 0);
  const { name } = layer.ontology;
  const hidden = model === 'hidden';
  const named = model !== null && model !== 'hidden' ? model : null;
  const all = ontologyRows(layer);
  const rows = hidden ? ontologyRows(layer, { hideData: true }) : all;
  return {
    format: ONTOLOGY_FORMAT,
    meta: {
      ontology_id: layer.ontology.id,
      layer_version: version,
      exported_at: at,
      ...(named ? { semantic_model_id: named.id, semantic_model_name: named.name, semantic_model_version: String(named.version) } : {}),
      other_sheets_note: META_NOTE,
    },
    start: {
      title: name,
      subtitle: SUBTITLE,
      steps: STEPS,
      facts: [
        ['Ontology', name],
        ['Description', layer.document.description ?? layer.ontology.description ?? ''],
        ['Exported (UTC)', at.slice(0, 16).replace('T', ' ')],
        ['Version', version],
        ['Data from', named ? `${named.name}, version ${named.version}` : hidden ? HIDDEN_MODEL : 'No semantic model yet'],
        ...(named ? [['Connections', named.connections.join(', ') || 'None'] as [string, string]] : []),
        ['With data', withData(layer, all)],
        NO_DATA_NEEDED,
        ['Not in this file', keptButNotShown(layer.document, layer.concepts)],
        ['What the columns mean', COLUMNS_MEAN],
        ['Import it safely', IMPORT_SAFELY],
      ],
    },
    ...sheetsAndLists(rows),
  };
}

// ─── The template ────────────────────────────────────────────────────────────

const attribute = (displayName: string, valueKind: ValueKind, description: string, identifier = false) => ({
  displayName,
  valueKind,
  description,
  identifier,
});

const concept = (displayName: string, description: string, synonyms: string[], more: Partial<ComposeBody>): ComposeBody => ({
  displayName,
  domain: 'Sales',
  description,
  synonyms,
  attributes: [],
  relationships: [],
  ...more,
});

/** Customer and Product first: Sales order relates to them. */
const EXAMPLE: ComposeBody[] = [
  concept('Customer', 'A person or company that buys from us.', ['client', 'buyer'], {
    attributes: [
      attribute('Customer number', 'integer', 'Identifies one customer.', true),
      attribute('Name', 'text', 'The name of the person or company.'),
    ],
  }),
  concept('Product', 'Something we sell.', ['item'], {
    attributes: [
      attribute('Product number', 'text', 'Identifies one product.', true),
      attribute('List price', 'decimal', 'Price of one unit before discounts.'),
    ],
  }),
  concept('Sales order', 'An order a customer placed.', ['order'], {
    attributes: [
      attribute('Order number', 'integer', 'Identifies one sales order.', true),
      attribute('Order date', 'date', 'Day the customer placed the order.'),
    ],
    relationships: [
      { verb: 'is placed by', concept: 'Customer', description: 'Every order has one customer.' },
      { verb: 'is for', concept: 'Product', description: 'The product the order asks for.' },
    ],
  }),
];

/** The business layer of the example: the template and the starter files (`ontology-starter.ts`) hold it. */
export function exampleLayer(): { ontology: OntologyDocument; mappings: ConceptMapping[] } {
  let layer: { ontology: OntologyDocument; mappings: ConceptMapping[] } = {
    ontology: { name: 'Example', concepts: [] },
    mappings: [],
  };
  for (const body of EXAMPLE) layer = composeNew(layer, body);
  const ontology = withListedDomains<OntologyDocument>(layer.ontology, [{ name: 'Sales', description: 'What we sell, and to whom.' }]);
  return { ontology, mappings: layer.mappings };
}

export function ontologyTemplate(): WorkbookInput {
  const layer = exampleLayer();
  const rows = ontologyRows({
    ontology: {},
    document: layer.ontology,
    concepts: layer.ontology.concepts.map((document) => ({ id: '', document, mapping: null })),
  });
  // Sales order first, as people read it; no ids: every row is new
  const order = ['Sales order', 'Customer', 'Product'];
  for (const key of ONTOLOGY_SHEET_KEYS) {
    rows[key] = rows[key]
      .map((row) => ({ id: null, cells: row.cells }))
      .sort((a, b) => order.indexOf(a.cells.concept as string) - order.indexOf(b.cells.concept as string));
  }
  return {
    format: ONTOLOGY_FORMAT,
    meta: { other_sheets_note: META_NOTE },
    start: {
      title: 'Ontology template',
      subtitle: SUBTITLE,
      steps: STEPS,
      facts: [['Example rows', 'Example rows: replace them with yours.'], NO_DATA_NEEDED],
    },
    ...sheetsAndLists(rows),
  };
}
