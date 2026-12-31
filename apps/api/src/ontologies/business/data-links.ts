/**
 * The data links of a file against the semantic model of an ontology (OSL.8,
 * #1511). Pure: one comparison for the workbook and the Ossie documents.
 *
 * A link is a table, a field or a relationship a concept of the file reads.
 * Only the links of concepts that have no data here are at stake: a concept
 * with data keeps it. A link that does not fit is left out and listed; it is
 * never an error. A wrong attribute link leaves out that link; a wrong table or
 * key, or links into two tables, leave out all links of the concept.
 */
import { expressionFieldRefs, indexSemanticModel, type FieldReference, type SemanticModelIndex } from './business-expressions';
import type { ConceptDocument, ConceptMapping, LinkMapping, ObjectMapping } from './business.types';

export type DataLinkState = 'none_in_file' | 'no_model' | 'same' | 'other' | 'unknown';
export type DataLinkChoice = 'use_fitting' | 'leave_out';
export type DataLinkKind = 'table' | 'field' | 'relationship';
export type DataLinkReason = 'no_model' | 'unknown_table' | 'unknown_field' | 'several_tables' | 'unknown_relationship';

/** Most links a report lists. */
export const MAX_NOT_FITTING = 500;

/** `column` of a link that does not fit: the words of the workbook's headers. */
export const LINK_COLUMNS: Record<DataLinkKind, string> = { table: 'Data table', field: 'Data field', relationship: 'Data relationship' };

export interface JudgedLink {
  concept: string;
  kind: DataLinkKind;
  column: string;
  value: string;
  /** Null: the model here has it. */
  reason: DataLinkReason | null;
}

export interface NotFittingLink {
  concept: string;
  column: string;
  value: string;
  reason: DataLinkReason;
}

export interface DataLinkReport {
  state: DataLinkState;
  file: { name: string; version: number | null } | null;
  here: { name: string; version: number } | { hidden: true } | null;
  /** Concepts of the file whose links are at stake. */
  concepts: number;
  links: number;
  /** Of these, those the model here has. */
  fit: number;
  notFitting: NotFittingLink[];
}

/** The semantic model a file says it was exported with. */
export interface FileModelFacts {
  id: string | null;
  name: string | null;
  version: number | null;
}

/** The semantic model of the ontology. `hidden`: the person may not use it. */
export interface HereModel {
  id: string;
  name: string;
  version: number;
  hidden: boolean;
}

export function linkState(fileModelId: string | null, hereModelId: string | null, hasLinks: boolean): DataLinkState {
  if (!hasLinks) return 'none_in_file';
  if (hereModelId === null) return 'no_model';
  if (fileModelId === null) return 'unknown';
  return fileModelId === hereModelId ? 'same' : 'other';
}

/** What an import does with the links when the person does not say: of another model, they are left out. */
export function chooseDataLinks(asked: DataLinkChoice | undefined, fileModelId: string | null, hereModelId: string | null): DataLinkChoice {
  return asked ?? (fileModelId !== null && hereModelId !== null && fileModelId !== hereModelId ? 'leave_out' : 'use_fitting');
}

export function dataLinkReport(input: {
  file: FileModelFacts | null;
  here: HereModel | null;
  links: readonly JudgedLink[];
  /** The file has data links, those of concepts with data here included. */
  hasLinks?: boolean;
}): DataLinkReport {
  const { file, here, links } = input;
  const notFitting = links.flatMap(({ concept, column, value, reason }) => (reason === null ? [] : [{ concept, column, value, reason }]));
  return {
    state: linkState(file?.id ?? null, here?.id ?? null, links.length > 0 || input.hasLinks === true),
    file: file && (file.id !== null || file.name !== null) ? { name: file.name ?? '', version: file.version } : null,
    here: here ? (here.hidden ? { hidden: true } : { name: here.name, version: here.version }) : null,
    concepts: new Set(links.map((l) => l.concept)).size,
    links: links.length,
    fit: links.length - notFitting.length,
    notFitting: notFitting.slice(0, MAX_NOT_FITTING),
  };
}

/** How many links an import leaves out, for the audit. */
export const linksLeftOut = (report: Pick<DataLinkReport, 'links' | 'fit'>, choice: DataLinkChoice): number =>
  choice === 'leave_out' ? report.links : report.links - report.fit;

/** The semantic model a workbook names in its hidden sheet. */
export function workbookModelFacts(meta: Record<string, string | undefined>): FileModelFacts | null {
  const id = meta.semantic_model_id || null;
  const name = meta.semantic_model_name || null;
  const version = Number(meta.semantic_model_version);
  return id || name ? { id, name, version: Number.isInteger(version) && version > 0 ? version : null } : null;
}

/** The concepts a write removes that have data here, by their stored name. */
export function conceptsLosingData(
  stored: { mappings: readonly ConceptMapping[] },
  after: readonly ConceptDocument[],
  renames: Record<string, string> = {},
): string[] {
  const names = new Set(after.map((c) => c?.name));
  return stored.mappings.map((m) => m.concept).filter((name) => !names.has(renames[name] ?? name));
}

// ─── Ossie concept mappings ──────────────────────────────────────────────────

const lc = (s: string) => s.toLowerCase();
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function refsOf(om: unknown): FieldReference[] {
  const out: FieldReference[] = [];
  const visit = (node: unknown) => {
    if (!isObject(node)) return;
    if (typeof node.expression === 'string') out.push(...expressionFieldRefs(node.expression));
    if (Array.isArray(node.referent_mappings)) node.referent_mappings.forEach(visit);
  };
  visit(om);
  return out;
}

const written = (refs: FieldReference[]) => refs.map((r) => `${r.dataset}.${r.field}`).join(', ');

/** Why the model does not have what these references name; null when it does. */
function missing(refs: FieldReference[], model: SemanticModelIndex): 'unknown_table' | 'unknown_field' | null {
  for (const { dataset, field } of refs) {
    const found = model.get(lc(dataset));
    if (!found) return 'unknown_table';
    if (!found.fields.has(lc(field))) return 'unknown_field';
  }
  return null;
}

/**
 * The links of concept mappings of concepts that have no data here, and the
 * mappings reduced to those that fit. A mapping that is not shaped like one is
 * returned as it is, for the validator to refuse.
 */
export function judgeMappings(input: {
  mappings: readonly ConceptMapping[];
  semanticModel: unknown;
  /** The concepts of the resulting ontology: they tell an attribute from a relationship. */
  concepts: readonly ConceptDocument[];
}): { mappings: ConceptMapping[]; links: JudgedLink[] } {
  const model = indexSemanticModel(input.semanticModel);
  const concepts = new Map(input.concepts.flatMap((c) => (isObject(c) ? [[c.name, c] as const] : [])));
  const links: JudgedLink[] = [];
  const mappings: ConceptMapping[] = [];

  for (const mapping of input.mappings) {
    const concept = mapping.concept;
    const own: JudgedLink[] = [];
    const add = (kind: DataLinkKind, value: string, reason: DataLinkReason | null) => {
      const link: JudgedLink = { concept, kind, column: LINK_COLUMNS[kind], value, reason: model ? reason : 'no_model' };
      own.push(link);
      return link;
    };
    /** A reason for which every link of the concept is left out. */
    let whole: DataLinkReason | null = model ? null : 'no_model';

    const objects = Array.isArray(mapping.object_mappings) ? mapping.object_mappings : [];
    const keys = objects.flatMap(refsOf);
    const tables = new Map(keys.map((r) => [lc(r.dataset), r.dataset]));
    if (tables.size > 0) {
      const reason = tables.size > 1 ? 'several_tables' : model ? missing(keys, model) : null;
      whole ??= reason;
      add('table', [...tables.values()].join(', '), reason);
    }

    const identifiers = new Set(concepts.get(concept)?.identify_by ?? []);
    const prefix = `${concept}.`;
    /** The node without what does not fit; null when nothing of it is left. */
    const walk = (node: LinkMapping, subjectFits: boolean, subjects: ReadonlySet<string>): LinkMapping | null => {
      const om = node?.object_mapping as ObjectMapping | undefined;
      const refs = refsOf(om);
      // Ossie lets a subject be found in another table (the node without a relationship): its attributes are read there
      const within = node?.relationship === undefined ? new Set([...subjects, ...refs.map((r) => lc(r.dataset))]) : subjects;
      let fits = subjectFits;
      let keep = true;
      if (typeof node?.relationship === 'string') {
        const name = node.relationship.startsWith(prefix) ? node.relationship.slice(prefix.length) : node.relationship;
        const target = om?.concept === undefined ? undefined : concepts.get(om.concept);
        if (target?.type === 'EntityType') {
          const reason = !subjectFits || (model && missing(refs, model)) ? 'unknown_relationship' : null;
          keep = add('relationship', written(refs) || name, reason).reason === null;
        } else {
          const elsewhere = tables.size > 0 && refs.some((r) => !within.has(lc(r.dataset)));
          const reason: DataLinkReason | null = elsewhere ? 'several_tables' : model ? missing(refs, model) : null;
          if (elsewhere || reason === 'unknown_table' || (reason === 'unknown_field' && identifiers.has(name))) whole ??= reason;
          keep = add('field', written(refs) || name, reason).reason === null;
        }
      } else if (model && missing(refs, model)) {
        // A subject found in another table: without it, nothing under it can be read
        fits = false;
      }
      const children = Array.isArray(node?.children) ? node.children.flatMap((c) => walk(c, fits, within) ?? []) : undefined;
      if (node?.relationship === undefined && (children?.length ?? 0) === 0) return null;
      if (!keep || !fits) return null;
      return { ...node, ...(children ? { children } : {}) };
    };
    const kept = Array.isArray(mapping.link_mappings) ? mapping.link_mappings.flatMap((n) => walk(n, true, new Set(tables.keys())) ?? []) : undefined;

    if (whole) for (const link of own) link.reason ??= whole;
    links.push(...own);
    if (!whole) {
      const { link_mappings: _links, ...rest } = mapping;
      mappings.push({ ...rest, ...(kept && kept.length > 0 ? { link_mappings: kept } : {}) });
    }
  }
  return { mappings, links };
}
